// [INPUT]: 冻结的副本或实例独占锁、含 WAL 事务的 SQLite 快照、裸仓库和默认及外置资源文件
// [OUTPUT]: 在线与停服备份目标隔离、仓库及 Release/Issue 附件与 LFS 对象图校验与回收、整库和单仓恢复、原管理员优先恢复、清除原部署覆盖、邮件与 Webhook 停用、令牌与公钥失效及清理
// [POS]: 仅接受当前格式的本机数据，整库恢复目标必须为空，单仓恢复仅限当前实例
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*};
use std::{
    collections::BTreeMap,
    io::Read,
    os::unix::fs::{MetadataExt, PermissionsExt},
};
pub fn size(path: &Path) -> R<i64> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() {
        let mut n = 0_i64;
        for f in fs::read_dir(path)? {
            n = n.checked_add(size(&f?.path())?).ok_or_else(full)?;
        }
        Ok(n)
    } else {
        Ok(i64::try_from(meta.len())?)
    }
}
fn db_usage(c: &Ctx) -> &'static str {
    c.db.dialect(
        "SELECT coalesce((SELECT sum(json_extract(body,'$.size')) FROM assets WHERE repo=?),0) + coalesce((SELECT sum(size) FROM issue_attachments WHERE repo=?),0)",
        "SELECT (coalesce((SELECT sum((body::jsonb->>'size')::bigint) FROM assets WHERE repo=?),0) + coalesce((SELECT sum(size) FROM issue_attachments WHERE repo=?),0))::bigint",
    )
}
pub fn usage(c: &Ctx, r: &Repository) -> R<i64> {
    let bytes: i64 =
        c.db.query_row(db_usage(c), params![&r.id, &r.id], |row| row.get(0))?;
    // 默认 LFS 已计入裸仓目录，外置 LFS 逐仓计入逻辑大小。
    let external: i64 = c.db.query_row(
        "SELECT CAST(coalesce(sum(l.size),0) AS BIGINT) FROM lfs_objects l JOIN settings s
        ON s.key='resource-ref/lfs/' || l.repo || '/' || l.oid WHERE l.repo=?",
        [&r.id],
        |row| row.get(0),
    )?;
    Ok(bytes
        .checked_add(external)
        .ok_or_else(full)?
        .checked_add(size(&git::path(c, r))?)
        .ok_or_else(full)?)
}
pub(crate) fn digest(path: &Path) -> R<String> {
    let mut file = fs::File::open(path)?;
    let mut sha = Sha256::new();
    let mut buf = vec![0; 65536];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n]);
    }
    Ok(hex::encode(sha.finalize()))
}
pub(crate) fn copy(
    base: &Path,
    dest: &Path,
    key: &Path,
    manifest: &mut BTreeMap<PathBuf, String>,
) -> R<()> {
    let source = base.join(key);
    let target = dest.join(key);
    let meta = fs::symlink_metadata(&source)?;
    ensure!(!meta.is_symlink(), "refusing symbolic link");
    if meta.is_dir() {
        // 容器内两个不同路径可能绑定自宿主机的同一目录。
        let stage = fs::metadata(dest)?;
        ensure!(
            (meta.dev(), meta.ino()) != (stage.dev(), stage.ino()),
            blocked("copy would include its destination")
        );
        fs::create_dir(&target)?;
        for f in fs::read_dir(source)? {
            copy(base, dest, &key.join(f?.file_name()), manifest)?;
        }
    } else {
        ensure!(meta.is_file(), "not regular file");
        fs::copy(&source, &target)?;
        let sum = digest(&target)?;
        ensure!(digest(&source)? == sum, "source changed");
        manifest.insert(key.into(), sum);
    }
    Ok(())
}
pub(crate) fn verify(root: &Path, db: &Connection) -> R<()> {
    verify_local(root, db)?;
    crate::object_storage::batch(root, db, "")?.run(None)
}

fn verify_local(root: &Path, db: &Connection) -> R<()> {
    if !db.postgres() {
        ensure!(
            db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok",
            "database damaged"
        );
        ensure!(
            db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))? == 0,
            "foreign key check failed"
        );
    }
    for r in jsons::<Repository, _>(db, "SELECT body FROM repos", [])? {
        verify_one(root, db, &r)?;
    }
    Ok(())
}
pub(crate) fn verify_one(root: &Path, db: &Connection, r: &Repository) -> R<()> {
    let dir = root.join("repos").join(&r.id);
    opengit_git_storage::verify(&dir)?;
    crate::lfs::verify(db, &r.id, &dir)?;
    let bare = git2::Repository::open_bare(&dir)?;
    let branch = format!("refs/heads/{}", r.branch);
    ensure!(
        bare.find_reference("HEAD")?.symbolic_target()? == Some(branch.as_str()),
        "{}: HEAD mismatch",
        r.id
    );
    let initialized: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key=?)",
        [&format!("initialized/{}", r.id)],
        |row| row.get(0),
    )?;
    if initialized {
        git::exact(&dir, &branch)?;
    }
    for (number, head, base, ancestor) in db.rows(
        "SELECT number,head,base,ancestor FROM mr_versions WHERE repo=?",
        [&r.id],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        },
    )? {
        for oid in [&head, &base] {
            ensure!(
                bare.refname_to_id(&format!("refs/opengit/mr/{number}/{oid}"))?
                    .to_string()
                    == *oid,
                "lost MR snapshot"
            );
        }
        ensure!(
            bare.merge_base(head.parse()?, base.parse()?)?.to_string() == ancestor,
            "invalid MR ancestor"
        );
    }
    for rel in jsons::<Release, _>(db, "SELECT body FROM releases WHERE repo=?", [&r.id])? {
        if !rel.draft {
            ensure!(
                git::resolve(&dir, &format!("refs/tags/{}", rel.tag))? == rel.oid,
                "release tag mismatch"
            );
        }
    }
    for asset in jsons::<Asset, _>(
        db,
        "SELECT body FROM assets a WHERE repo=? AND NOT EXISTS
        (SELECT 1 FROM settings WHERE key='resource-ref/release-assets/' || a.id)",
        [&r.id],
    )? {
        let path = root.join("blobs").join(&asset.id);
        let metadata = fs::symlink_metadata(&path)?;
        ensure!(
            metadata.is_file()
                && i64::try_from(metadata.len())? == asset.size
                && digest(&path)? == asset.sha256,
            "asset damaged"
        );
    }
    for (id, size, sha256, location) in db.rows(
        "SELECT a.id,a.size,a.sha256,coalesce(s.value,'local') FROM issue_attachments a
        LEFT JOIN settings s ON s.key='s3-attachment/' || a.id WHERE a.repo=?
        AND NOT EXISTS (SELECT 1 FROM settings WHERE key='resource-ref/issue-attachments/' || a.id)",
        [&r.id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        },
    )? {
        if location == "stored" {
            continue;
        }
        ensure!(
            matches!(location.as_str(), "local" | "retired"),
            "invalid attachment location"
        );
        let path = root.join("blobs").join(&id);
        let metadata = fs::symlink_metadata(&path)?;
        ensure!(
            metadata.is_file()
                && i64::try_from(metadata.len())? == size
                && digest(&path)? == sha256,
            "issue attachment damaged"
        );
    }
    Ok(())
}
fn reset(db: &mut Connection, restore: bool) -> R<()> {
    let secret = crate::config("RECOVERY_TOKEN")
        .and_then(|v| v.into_string().ok())
        .ok_or_else(|| bad("OPENGIT_RECOVERY_TOKEN required"))?;
    ensure!(secret.len() >= 32, "recovery token too short");
    let tx = db.transaction()?;
    let login: String = if !restore && std::env::args().nth(1).as_deref() == Some("recover-user") {
        let login = std::env::args()
            .nth(2)
            .ok_or_else(|| bad("login required"))?;
        tx.query_row(
            "SELECT name FROM principals WHERE kind='user' AND NOT disabled AND name=?",
            [&login],
            |r| r.get(0),
        )?
    } else {
        tx.query_row(
            "SELECT name FROM principals WHERE admin AND NOT disabled ORDER BY CASE WHEN name=coalesce((SELECT value FROM settings WHERE key='password_seed_admin'),'') THEN 1 ELSE 0 END,name LIMIT 1",
            [],
            |r| r.get(0),
        )?
    };
    if restore {
        tx.execute_batch("DELETE FROM settings WHERE key='deployment'; DELETE FROM ssh_keys; DELETE FROM tokens; DELETE FROM invitations; DELETE FROM requests;")?;
        // 恢复后的实例不应自动向旧地址泄露事件。卷内的加密密钥不进便携快照。
        tx.execute_batch("DELETE FROM webhook_deliveries; UPDATE webhooks SET active=false,sealed='',version=version+1;")?;
        tx.execute_batch(
            "DELETE FROM mail_deliveries;
             UPDATE mail_settings SET enabled=false,sealed='';
             UPDATE email_preferences SET enabled=false,verified=false,challenge='',sent_at=0,failures=0;
             DELETE FROM two_factor_methods;
             DELETE FROM two_factor_recovery_codes;
             DELETE FROM two_factor_challenges;",
        )?;
        tx.execute("UPDATE settings SET value=? WHERE key='epoch'", [&id()])?;
    } else {
        tx.execute("DELETE FROM ssh_keys WHERE login=?", [&login])?;
        tx.execute("DELETE FROM tokens WHERE login=?", [&login])?;
    }
    tx.execute("INSERT INTO tokens(id,digest,login,repo,role,expires,service,name) VALUES(?,?,?,'',5,?,false,'recovery')",params![id(),hash(secret),login,now()+86400])?;
    tx.execute("INSERT INTO events(repo,actor,action,detail,number,created) VALUES('','local','recovery',?,0,?)",params![login,now()])?;
    tx.commit()?;
    Ok(())
}
pub(crate) fn vacant(dest: &Path) -> R<()> {
    match fs::symlink_metadata(dest) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(_) => Err(Status::already_exists("destination exists").into()),
    }
}

// canonicalize 无法识别容器里的重复挂载。尤其不能将快照写入 pending，
// 否则重启时会把目录当作未完成的引用更新。仓库和附件的深层目录在遍历时核对。
pub(crate) fn check_backup_parent(root: &Path, parent: &Path) -> R<()> {
    let outside = || blocked("backup directory inside data volume");
    ensure!(!parent.starts_with(root), outside());
    let target = fs::metadata(parent)?;
    for dir in ["", "pending", "tmp", "repos", "blobs"] {
        let source = match fs::metadata(root.join(dir)) {
            Ok(value) => value,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        ensure!(
            (source.dev(), source.ino()) != (target.dev(), target.ino()),
            outside()
        );
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn backup_parent_rejects_directory_aliases() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    fs::create_dir(&root).unwrap();
    check_backup_parent(&root, tmp.path()).unwrap();
    for dir in ["pending", "tmp", "repos", "blobs"] {
        let source = root.join(dir);
        fs::create_dir(&source).unwrap();
        // 模拟不同绝对路径指向同一设备和 inode，覆盖仅检查路径前缀的漏洞。
        let alias = tmp.path().join(dir);
        std::os::unix::fs::symlink(source, &alias).unwrap();
        let error = check_backup_parent(&root, &alias).unwrap_err();
        assert_eq!(status(error).code(), tonic::Code::FailedPrecondition);
    }
}

fn snapshot(root: &Path, dest: &Path, source_db: Option<&Connection>) -> R<()> {
    vacant(dest)?;
    let parent = dest
        .parent()
        .filter(|v| !v.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = parent.canonicalize()?;
    ensure!(
        !parent.starts_with(root.canonicalize()?),
        bad("destination must be outside the source tree")
    );
    if source_db.is_some() {
        check_backup_parent(&root.canonicalize()?, &parent)?;
    }
    let tmp = tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(&parent)?;
    let mut sums = BTreeMap::new();
    let metadata = Path::new("meta.db");
    if let Some(db) = source_db {
        // 旧读事务会阻塞 WAL 检查点。通过 SQLite 读取最新提交的完整快照。
        let target = tmp.path().join(metadata);
        crate::snapshot::save(db, tmp.path())?;
        sums.insert(metadata.to_owned(), digest(&target)?);
    } else {
        copy(root, tmp.path(), metadata, &mut sums)?;
    }
    for key in ["repos", "blobs"] {
        copy(root, tmp.path(), Path::new(key), &mut sums)?;
    }
    if source_db.is_none() {
        let expected: BTreeMap<PathBuf, String> =
            serde_json::from_reader(fs::File::open(root.join("manifest.json"))?)?;
        ensure!(expected == sums, "backup manifest mismatch");
        fs::create_dir(tmp.path().join("pending"))?;
        let mut db = Connection::local(tmp.path())?;
        crate::migrations::prepare(tmp.path(), &mut db, None)?;
        crate::object_storage::localize(&db)?;
        verify_local(tmp.path(), &db)?;
        reset(&mut db, true)?;
        drop(db);
        crate::snapshot::restore(tmp.path())?;
        fs::write(
            tmp.path().join("local-only"),
            "review restored grants before remote access",
        )?;
    } else if let Some(db) = source_db {
        let remote = crate::object_storage::batch(root, db, "")?;
        crate::security::space(&parent, remote.bytes()?)?;
        remote.run(Some((tmp.path(), &mut sums)))?;
        fs::write(tmp.path().join("manifest.json"), encode(&sums)?)?;
    }
    fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700))?;
    if source_db.is_some() {
        crate::restore_repo::flush_tree(tmp.path())?;
        crate::security::space(&parent, 0)?;
    }
    publish(&tmp, dest, &parent)
}

pub(crate) fn publish(tmp: &tempfile::TempDir, dest: &Path, parent: &Path) -> R<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    // 预检之后目标仍可能被另一份任务占用，包括空目录和悬空链接。
    match renameat_with(CWD, tmp.path(), CWD, dest, RenameFlags::NOREPLACE) {
        Ok(()) => fs::File::open(parent)?.sync_all()?,
        Err(rustix::io::Errno::EXIST) => {
            return Err(Status::already_exists("destination exists").into());
        }
        Err(e) => return Err(e.into()),
    }
    Ok(())
}
pub fn offline(root: &Path, action: &str) -> R<()> {
    let other = || {
        std::env::args_os()
            .nth(2)
            .map(PathBuf::from)
            .ok_or_else(|| bad("directory required"))
    };
    if action == "restore" {
        return snapshot(&other()?, root, None);
    }
    ensure!(
        root.join("meta.db").is_file() || root.join("postgres.id").is_file(),
        "missing data"
    );
    let _lock = lock(root)?;
    let mut db = connect(root)?;
    crate::migrations::prepare(root, &mut db, None)?;
    if action == "migrate" {
        return Ok(());
    }
    git::recover(root, &mut db)?;
    match action {
        "restore-repo" => crate::restore_repo::run(root, &mut db, &other()?),
        "verify" => verify(root, &db),
        "recover-admin" | "recover-user" => reset(&mut db, false),
        "allow-remote" => {
            fs::remove_file(root.join("local-only"))?;
            Ok(())
        }
        "backup" => {
            verify_local(root, &db)?;
            snapshot(root, &other()?, Some(&db))
        }
        "gc" => {
            verify(root, &db)?;
            crate::object_storage::collect(root, &db)?;
            for dir in ["repos", "blobs"] {
                for entry in fs::read_dir(root.join(dir))? {
                    let path = entry?.path();
                    let key = path.file_name().unwrap().to_string_lossy();
                    if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                        continue;
                    }
                    let keep: bool = if dir == "repos" {
                        db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM repos WHERE id=?)",
                            [&key.as_ref()],
                            |r| r.get(0),
                        )?
                    } else {
                        db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM assets WHERE id=? UNION ALL SELECT 1 FROM issue_attachments WHERE id=?)",
                            params![&key.as_ref(), &key.as_ref()],
                            |r| r.get(0),
                        )?
                    };
                    if !keep {
                        if dir == "repos" {
                            fs::remove_dir_all(path)?;
                        } else {
                            fs::remove_file(path)?;
                        }
                    } else if dir == "repos" {
                        crate::collaboration::expire(&db, &key, &path)?;
                        opengit_git_storage::gc(&path)?;
                        crate::lfs::gc(&db, &key, &path)?;
                    }
                }
            }
            Ok(())
        }
        _ => Err(bad(
            "expected backup, restore, restore-repo, verify, gc, recover-admin, recover-user or allow-remote",
        )),
    }
}
