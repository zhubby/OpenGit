// [INPUT]: 实例独占锁、含 WAL 事务的 SQLite 快照、裸仓库和不可变附件
// [OUTPUT]: 停服备份、对象图校验与回收、恢复、令牌与公钥失效及清理
// [POS]: 仅接受当前格式的本机数据，恢复目标必须为空
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*};
use std::{collections::BTreeMap, io::Read, os::unix::fs::PermissionsExt};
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
        "SELECT coalesce(sum(json_extract(body,'$.size')),0) FROM assets WHERE repo=?",
        "SELECT coalesce(sum((body::jsonb->>'size')::bigint),0)::bigint FROM assets WHERE repo=?",
    )
}
pub fn usage(c: &Ctx, r: &Repository) -> R<i64> {
    let bytes: i64 = c.db.query_row(db_usage(c), [&r.id], |row| row.get(0))?;
    Ok(bytes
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
fn copy(base: &Path, dest: &Path, key: &Path, manifest: &mut BTreeMap<PathBuf, String>) -> R<()> {
    let source = base.join(key);
    let target = dest.join(key);
    let meta = fs::symlink_metadata(&source)?;
    ensure!(!meta.is_symlink(), "refusing symbolic link");
    if meta.is_dir() {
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
fn verify(root: &Path, db: &Connection) -> R<()> {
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
    for asset in jsons::<Asset, _>(db, "SELECT body FROM assets WHERE repo=?", [&r.id])? {
        ensure!(
            digest(&root.join("blobs").join(asset.id))? == asset.sha256,
            "asset damaged"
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
            "SELECT name FROM principals WHERE admin AND NOT disabled LIMIT 1",
            [],
            |r| r.get(0),
        )?
    };
    if restore {
        tx.execute_batch("DELETE FROM ssh_keys; DELETE FROM tokens; DELETE FROM invitations; DELETE FROM requests;")?;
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
fn snapshot(root: &Path, dest: &Path, source_db: Option<&Connection>) -> R<()> {
    ensure!(!dest.exists(), "destination exists");
    let parent = dest
        .parent()
        .filter(|v| !v.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = parent.canonicalize()?;
    ensure!(
        !parent.starts_with(root.canonicalize()?),
        bad("destination must be outside the source tree")
    );
    let tmp = tempfile::tempdir_in(parent)?;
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
        verify(tmp.path(), &db)?;
        reset(&mut db, true)?;
        drop(db);
        crate::snapshot::restore(tmp.path())?;
        fs::write(
            tmp.path().join("local-only"),
            "review restored grants before remote access",
        )?;
    } else {
        fs::write(tmp.path().join("manifest.json"), encode(&sums)?)?;
    }
    fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700))?;
    fs::rename(tmp.path(), dest)?;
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
        "verify" => verify(root, &db),
        "recover-admin" | "recover-user" => reset(&mut db, false),
        "allow-remote" => {
            fs::remove_file(root.join("local-only"))?;
            Ok(())
        }
        "backup" => {
            verify(root, &db)?;
            snapshot(root, &other()?, Some(&db))
        }
        "gc" => {
            verify(root, &db)?;
            for (dir, table) in [("repos", "repos"), ("blobs", "assets")] {
                for entry in fs::read_dir(root.join(dir))? {
                    let path = entry?.path();
                    let key = path.file_name().unwrap().to_string_lossy();
                    if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                        continue;
                    }
                    let keep: bool = db.query_row(
                        &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=?)"),
                        [&key.as_ref()],
                        |r| r.get(0),
                    )?;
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
            "expected backup, restore, verify, gc, recover-admin, recover-user or allow-remote",
        )),
    }
}
