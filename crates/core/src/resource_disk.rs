// [INPUT]: 管理员指定的 Core 本地目录、受控资源类别和随机对象 ID
// [OUTPUT]: 本地目录探测、无覆盖写入、限长读取和按登记删除
// [POS]: 自定义磁盘与实例默认路径隔离，按目录描述符操作，拒绝跟随类别目录或对象的符号链接
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use rustix::fs::{AtFlags, Mode, OFlags, mkdirat, open, openat, unlinkat};
use std::{
    fs::File,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
};

fn invalid() -> anyhow::Error {
    bad("invalid local resource directory")
}
fn unavailable() -> anyhow::Error {
    blocked("resource directory unavailable")
}

fn directory(path: &Path) -> R<File> {
    let mut fd = open("/", OFlags::DIRECTORY | OFlags::CLOEXEC, Mode::empty())?;
    for part in path.iter().skip(1) {
        fd = openat(
            fd,
            part,
            OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW,
            Mode::empty(),
        )
        .map_err(|_| unavailable())?;
    }
    Ok(fd.into())
}

pub(super) fn resolve(root: &Path, raw: &str) -> R<PathBuf> {
    ensure!(
        raw.starts_with('/')
            && raw.len() <= 4096
            && raw.trim() == raw
            && !raw.chars().any(char::is_control)
            && raw[1..].split('/').all(|p| !matches!(p, "" | "." | "..")),
        invalid()
    );
    let path = Path::new(raw);
    ensure!(
        fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()),
        invalid()
    );
    let base = path.canonicalize().map_err(|_| unavailable())?;
    let root = root.canonicalize()?;
    ensure!(base != root && base.parent().is_some(), invalid());
    let meta = directory(&base)?.metadata()?;
    for name in ["", "blobs", "repos", "tmp", "pending"] {
        let reserved = root.join(name);
        ensure!(name.is_empty() || !base.starts_with(&reserved), invalid());
        if let Ok(other) = fs::metadata(&reserved) {
            ensure!(
                (meta.dev(), meta.ino()) != (other.dev(), other.ino()),
                invalid()
            );
        }
    }
    if let Some(backup) =
        crate::config("BACKUP_DIR").and_then(|s| PathBuf::from(s).canonicalize().ok())
    {
        ensure!(!base.starts_with(&backup), invalid());
    }
    Ok(base)
}

fn subdir(base: &Path, category: &str, create: bool) -> R<File> {
    ensure!(
        base.is_absolute()
            && base.components().all(|part| matches!(
                part,
                std::path::Component::RootDir | std::path::Component::Normal(_)
            )),
        invalid()
    );
    let parent = directory(base)?;
    if create {
        match mkdirat(&parent, category, Mode::RWXU) {
            Ok(()) => parent.sync_all()?,
            Err(rustix::io::Errno::EXIST) => (),
            Err(_) => return Err(unavailable()),
        }
    }
    Ok(openat(
        &parent,
        category,
        OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW,
        Mode::empty(),
    )
    .map_err(|_| unavailable())?
    .into())
}

fn create_file(dir: &File, key: &str) -> R<File> {
    Ok(openat(
        dir,
        key,
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )
    .map_err(|_| unavailable())?
    .into())
}

fn read_file(dir: &File, key: &str, size: u64) -> R<File> {
    let file: File = openat(
        dir,
        key,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .map_err(|_| unavailable())?
    .into();
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.len() == size,
        Status::data_loss("invalid resource file")
    );
    Ok(file)
}

fn test(dir: &File) -> R<()> {
    let key = id();
    let data = id();
    let mut out = create_file(dir, &key)?;
    let result = (|| -> R<()> {
        out.write_all(data.as_bytes())?;
        out.sync_all()?;
        let mut actual = [0; 32];
        read_file(dir, &key, 32)?.read_exact(&mut actual)?;
        ensure!(actual == data.as_bytes(), unavailable());
        Ok(())
    })();
    unlinkat(dir, &*key, AtFlags::empty())?;
    dir.sync_all()?;
    result
}

pub(super) fn probe(root: &Path, raw: &str) -> R<()> {
    if raw.is_empty() {
        for name in ["blobs", "repos"] {
            test(&directory(&root.join(name))?)?;
        }
    } else {
        let base = resolve(root, raw)?;
        for name in ["issue-attachments", "release-assets", "lfs"] {
            test(&subdir(&base, name, true)?)?;
        }
    }
    Ok(())
}

pub(super) struct Output {
    dir: File,
    file: File,
}

// 只有独占创建成功后才能提交位置登记，避免碰撞时将已有文件纳入清理范围。
pub(super) fn reserve(base: &Path, category: &str, key: &str) -> R<Output> {
    let dir = subdir(base, category, true)?;
    let file = create_file(&dir, key)?;
    Ok(Output { dir, file })
}

impl Output {
    pub(super) fn write(mut self, tmp: &Path, size: u64) -> R<()> {
        let mut input = File::open(tmp)?;
        ensure!(
            std::io::copy(&mut input, &mut self.file)? == size,
            blocked("resource size mismatch")
        );
        self.file.sync_all()?;
        self.dir.sync_all()?;
        Ok(())
    }
}

pub(super) fn get(base: &Path, category: &str, key: &str, size: u64) -> R<File> {
    read_file(&subdir(base, category, false)?, key, size)
}

pub(super) fn delete(base: &Path, category: &str, key: &str) -> R<()> {
    let dir = subdir(base, category, false)?;
    match unlinkat(&dir, key, AtFlags::empty()) {
        Ok(()) => dir.sync_all()?,
        Err(rustix::io::Errno::NOENT) => (),
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

#[test]
fn exclusive_reservation_keeps_existing_file() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let key = id();
    let path = base.join("lfs").join(&key);
    fs::create_dir(base.join("lfs")).unwrap();
    fs::write(&path, b"unrelated").unwrap();
    assert!(reserve(&base, "lfs", &key).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"unrelated");
}
