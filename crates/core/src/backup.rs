// [INPUT]: 完整管理员凭据、核对实际挂载位置的外置目录、数据库读视图和仓库文件、外置资源文件与在线磁盘预留
// [OUTPUT]: 带清单的独立在线快照，发布前复核权限并记录审计
// [POS]: 全局写事务内等待引用日志清理后冻结，在事务外校验、导出和复制，再用写事务发布
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{database::Mode, maintenance, store::*};
use std::{
    collections::BTreeMap,
    os::unix::fs::{MetadataExt, PermissionsExt},
};

const PREFIX: &str = ".opengit-freeze-";

// 只清理由本服务在私有临时目录创建的冻结副本。调用者已取得实例锁。
pub(crate) fn cleanup(root: &Path) -> R<()> {
    let dir = root.join("tmp");
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir(),
        "invalid temporary directory"
    );
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_dir()
            && entry.file_name().to_str().is_some_and(|s| {
                s.strip_prefix(PREFIX)
                    .is_some_and(|v| v.len() == 32 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            })
        {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

fn authorize(c: &Ctx) -> R<()> {
    c.authorize("create_backup")?;
    ensure!(c.admin, denied());
    c.unrestricted()
}

fn immutable(key: &Path) -> bool {
    let mut path = key.iter();
    match path.next().and_then(|v| v.to_str()) {
        Some("blobs") => true,
        Some("repos") => {
            path.next();
            match path.next().and_then(|v| v.to_str()) {
                Some("lfs") => path.next().is_some_and(|s| s == "objects"),
                Some("objects") => path.next().and_then(|s| s.to_str()).is_some_and(|dir| {
                    (dir == "pack"
                        && matches!(
                            key.extension().and_then(|v| v.to_str()),
                            Some("idx" | "pack" | "rev")
                        ))
                        || (dir.len() == 2 && dir.bytes().all(|v| v.is_ascii_hexdigit()))
                }),
                _ => false,
            }
        }
        _ => false,
    }
}

struct Frozen {
    dir: tempfile::TempDir,
    destination: fs::Metadata,
    bytes: u64,
}

impl Frozen {
    fn capture(&mut self, app: &App, key: &Path) -> R<()> {
        let root = &app.root;
        let source = root.join(key);
        let target = self.dir.path().join(key);
        let meta = fs::symlink_metadata(&source)?;
        if meta.is_dir() {
            for other in [&self.destination, &fs::metadata(self.dir.path())?] {
                ensure!(
                    (meta.dev(), meta.ino()) != (other.dev(), other.ino()),
                    blocked("backup overlaps data")
                );
            }
            fs::create_dir(target)?;
            for entry in fs::read_dir(&source)? {
                self.capture(app, &key.join(entry?.file_name()))?;
            }
        } else {
            ensure!(meta.is_file(), blocked("unexpected entry in data volume"));
            self.bytes = self.bytes.checked_add(meta.len()).ok_or_else(full)?;
            // 只有按内容寻址的对象和不可变附件可以临时共享 inode。引用、日志、
            // 配置等文件必须独立复制。不同文件系统或禁用硬链接时退回复制。
            if !immutable(key) || fs::hard_link(&source, &target).is_err() {
                app.check_space(self.dir.path(), meta.len())?;
                ensure!(fs::copy(source, target)? == meta.len(), "incomplete freeze");
            }
        }
        Ok(())
    }
}

fn create(app: &App, token: &str, name: String) -> R<BackupResult> {
    let root = app.root.as_path();
    let parent = crate::config("BACKUP_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir())
        .ok_or_else(|| blocked("configure an existing absolute OPENGIT_BACKUP_DIR"))?
        .canonicalize()?;
    maintenance::check_backup_parent(root, &parent)?;
    let dest = parent.join(&name);
    maintenance::vacant(&dest)?;
    let mut writer = connect(root)?;
    let mut reader = connect(root)?;
    let mut frozen = Frozen {
        dir: tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o700))
            .prefix(PREFIX)
            .rand_bytes(0)
            .suffix(&id())
            .tempdir_in(root.join("tmp"))?,
        destination: fs::metadata(&parent)?,
        bytes: 0,
    };
    let barrier = writer.transaction()?;
    authorize(&auth(&barrier, root, token)?)?;
    app.check_space(root, 0)?;
    ensure!(
        app.writes.lock().unwrap().is_empty(),
        blocked("push active")
    );
    app.journals.ensure_clean(root)?;
    ensure!(
        !root.join("restore-repo.pending").try_exists()?,
        blocked("recovery required")
    );
    let view = reader.begin(Mode::Read)?;
    // BEGIN 本身不会固定快照。先在全局写屏障内执行实际读操作。
    view.query_row("SELECT count(*) FROM schema_migrations", [], |row| {
        row.get::<_, i64>(0)
    })?;
    let created = now();
    for key in ["repos", "blobs"] {
        frozen.capture(app, Path::new(key))?;
    }
    barrier.commit()?;

    let remote = crate::object_storage::batch(root, &view, "")?;
    app.check_space(
        &parent,
        frozen.bytes.checked_add(remote.bytes()?).ok_or_else(full)?,
    )?;
    let stage = tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(&parent)?;
    crate::snapshot::save(&view, stage.path())?;
    view.commit()?;
    let mut sums = BTreeMap::new();
    for key in ["repos", "blobs"] {
        maintenance::copy(frozen.dir.path(), stage.path(), Path::new(key), &mut sums)?;
    }
    drop(frozen);
    remote.run(Some((stage.path(), &mut sums)))?;
    // 直接验证最终副本，避免在长时间校验期间保留 WAL 或 PostgreSQL 旧读视图。
    maintenance::verify(stage.path(), &Connection::local(stage.path())?)?;
    sums.insert(
        "meta.db".into(),
        maintenance::digest(&stage.path().join("meta.db"))?,
    );
    let manifest = encode(&sums)?;
    fs::write(stage.path().join("manifest.json"), &manifest)?;
    crate::restore_repo::flush_tree(stage.path())?;
    app.check_space(&parent, 0)?;
    let result = BackupResult {
        name,
        created,
        manifest_sha256: hash(&manifest),
    };
    let tx = writer.transaction()?;
    let c = auth(&tx, root, token)?;
    authorize(&c)?;
    tx.execute(
        "UPDATE tokens SET last_used=? WHERE id=? AND last_used<?",
        params![now(), c.token, now() - 60],
    )?;
    c.event("", "backup.created", &encode(&result)?, 0)?;
    maintenance::publish(&stage, &dest, &parent)?;
    tx.commit()?;
    Ok(result)
}

pub(crate) async fn run(
    app: &App,
    req: Request<BackupRequest>,
) -> Result<Response<BackupResult>, Status> {
    app.peer(&req)?;
    let token = bearer(&req)?;
    let keyed = req.metadata().get("idempotency-key").is_some();
    let input = req.into_inner();
    let (name, permit) = app
        .execute(token.clone(), true, move |c| {
            authorize(c)?;
            ensure!(!keyed, bad("unsupported idempotency key"));
            let permit = c
                .app
                .ok_or_else(denied)?
                .upkeep
                .backup
                .clone()
                .try_acquire_owned()
                .map_err(|_| blocked("backup already running"))?;
            Ok((name(&input.name)?, permit))
        })
        .await?;
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        create(&app, &token, name)
    })
    .await
    .map_err(|_| Status::internal("backup worker aborted"))?
    .map(Response::new)
    .map_err(status)
}
