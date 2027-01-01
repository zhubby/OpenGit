// [INPUT]: 同一实例的便携备份、现行授权、仓库 ID 或当前路径和独占锁
// [OUTPUT]: 单仓预演或替换、发布附件、议题与评论附件和 LFS 本地恢复及原外置引用退役、派生索引清理、关联保护、重放保护、恢复审计与可重入的失败回滚
// [POS]: 停服命令先在独立目录校验，依靠数据库提交标记核对文件切换
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    collaboration, issues, maintenance, migrations, relations, security, snapshot, store::*,
};
use anyhow::Context;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::ErrorKind,
};

const JOURNAL: &str = "restore-repo.pending";

fn valid(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn directory(path: &Path) -> R<()> {
    ensure!(
        fs::symlink_metadata(path)?.is_dir(),
        "expected directory {}",
        path.display()
    );
    Ok(())
}

// 复制独立数据库和所选仓库。备份中不相关的仓库即使损坏也不阻塞本仓抢修。
fn stage(
    backup: &Path,
    work: &Path,
    db: &Connection,
    repo: &Repository,
) -> R<(Connection, Vec<String>)> {
    let manifest = backup.join("manifest.json");
    ensure!(
        fs::symlink_metadata(&manifest)?.is_file(),
        "missing manifest"
    );
    let mut sums: BTreeMap<PathBuf, String> = serde_json::from_reader(fs::File::open(manifest)?)?;
    let mut copied = BTreeMap::new();
    let meta = Path::new("meta.db");
    security::space(work, fs::symlink_metadata(backup.join(meta))?.len())?;
    maintenance::copy(backup, work, meta, &mut copied)?;
    ensure!(
        copied.contains_key(meta) && copied.get(meta) == sums.get(meta),
        "backup metadata manifest mismatch"
    );
    let mut source = Connection::local(work)?;
    ensure!(
        source.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok",
        "backup database damaged"
    );
    let version: i64 = source.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(
        version >= 2,
        "single repository restore requires a newer backup"
    );
    migrations::prepare(work, &mut source, None)?;
    crate::object_storage::localize(&source)?;
    ensure!(
        setting(&source, "epoch")? == setting(db, "epoch")?,
        "backup belongs to a different instance or epoch"
    );
    let from = auth(&source, work, "")?;
    let actual = auth(db, work, "")?;
    let saved = from
        .lookup(&repo.id)
        .context("repository missing from backup")?;
    ensure!(
        saved.id == repo.id
            && saved.owner == repo.owner
            && saved.branch == repo.branch
            && saved.deleted == 0,
        "incompatible repository identity, owner, default branch or deletion state"
    );
    ensure!(
        collaboration::upstream(&from, &repo.id)? == collaboration::upstream(&actual, &repo.id)?,
        "fork ancestry changed"
    );
    let mut assets = BTreeSet::new();
    let mut stage_blob = |key: &str, size: i64| -> R<()> {
        ensure!(valid(key), "invalid backup attachment id");
        ensure!(
            !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE id=? AND repo<>?
                 UNION ALL SELECT 1 FROM issue_attachments WHERE id=? AND repo<>?)",
                params![key, repo.id, key, repo.id],
                |r| r.get::<_, bool>(0),
            )?,
            "attachment belongs to another repository"
        );
        let path = Path::new("blobs").join(key);
        let blob = fs::symlink_metadata(backup.join(&path))?;
        ensure!(
            blob.is_file() && i64::try_from(blob.len())? == size,
            "backup attachment manifest mismatch"
        );
        ensure!(assets.insert(path), "duplicate backup attachment id");
        Ok(())
    };
    for (key, body) in source.rows("SELECT id,body FROM assets WHERE repo=?", [&repo.id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let asset: Asset = decode(&body)?;
        ensure!(
            key == asset.id && asset.repo == repo.id,
            "invalid backup asset"
        );
        stage_blob(&key, asset.size)?;
    }
    for (key, size) in source.rows(
        "SELECT id,size FROM issue_attachments WHERE repo=?",
        [&repo.id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
    )? {
        stage_blob(&key, size)?;
    }
    for parent in ["repos", "blobs"] {
        directory(&backup.join(parent))?;
        fs::create_dir(work.join(parent))?;
    }
    let tree = Path::new("repos").join(&repo.id);
    sums.retain(|path, _| path == meta || path.starts_with(&tree) || assets.contains(path));
    let mut bytes = 0u64;
    for path in std::iter::once(&tree).chain(assets.iter()) {
        bytes = bytes
            .checked_add(u64::try_from(maintenance::size(&backup.join(path))?)?)
            .ok_or_else(full)?;
        ensure!(
            bytes <= u64::try_from(repo.quota)?,
            "current repository quota exceeded"
        );
        security::space(work, bytes)?;
    }
    for path in std::iter::once(&tree).chain(assets.iter()) {
        maintenance::copy(backup, work, path, &mut copied)?;
    }
    ensure!(copied == sums, "backup repository manifest mismatch");
    maintenance::verify_one(work, &source, &saved)?;
    let assets = assets
        .into_iter()
        .map(|p| {
            p.file_name()
                .and_then(|v| v.to_str())
                .map(str::to_owned)
                .context("bad asset name")
        })
        .collect::<R<Vec<_>>>()?;
    Ok((source, assets))
}

fn replace_content(source: &Connection, db: &Connection, repo: &str) -> R<()> {
    crate::object_storage::retire(db, repo)?;
    let last = issues::next_number(db, repo)? - 1;
    crate::merge::reserve_review_ids(db)?;
    // 看板和跨仓关系沿用现状。引用快照中不存在的工作项时整个恢复回滚。
    db.execute_batch(
        "CREATE TEMP TABLE saved_cards AS SELECT * FROM project_items WHERE false;
                      CREATE TEMP TABLE saved_links AS SELECT * FROM issue_links WHERE false;",
    )?;
    db.execute(
        "INSERT INTO saved_cards SELECT * FROM project_items WHERE repo=?",
        [&repo],
    )?;
    db.execute("INSERT INTO saved_links SELECT * FROM issue_links WHERE (repo=?1 AND target<>?1) OR (repo<>?1 AND target=?1)",[&repo])?;
    for table in [
        "items",
        "search",
        "search_symbols",
        "search_documents",
        "search_index_revisions",
        "metadata",
        "comments",
        "checks",
        "releases",
        "issue_attachments",
        "lfs_objects",
        "recycle",
        "forum_categories",
        "forum_topics",
        "wiki_revisions",
        "history_mappings",
        "merge_queue_backoff",
        "merge_queue",
    ] {
        db.execute(&format!("DELETE FROM {table} WHERE repo=?"), [&repo])?;
    }
    // 清除旧响应，保留已用请求键。删除整行会让超时后的重试重复执行。
    db.execute(
        "UPDATE requests SET digest='restored',result=? WHERE repo=?",
        params![Vec::<u8>::new(), repo],
    )?;
    snapshot::restore_content(source, db, repo)?;
    // 快照中有、当前已删除的附件也可能留有尚未回收的位置登记。
    crate::object_storage::retire(db, repo)?;
    db.execute("INSERT INTO project_items SELECT * FROM saved_cards", [])
        .context("linked project card would lose its target")?;
    for edge in db.rows(
        "SELECT repo,number,relation,target,other FROM saved_links",
        [],
        |row| {
            Ok(IssueRelation {
                repo: row.get(0)?,
                number: row.get(1)?,
                relation: row.get(2)?,
                target: row.get(3)?,
                other: row.get(4)?,
                remove: false,
            })
        },
    )? {
        relations::validate_graph(db, &edge)?;
        db.execute(
            "INSERT INTO issue_links VALUES(?,?,?,?,?)",
            params![
                edge.repo,
                edge.number,
                edge.relation,
                edge.target,
                edge.other
            ],
        )
        .context("linked issue would lose its target")?;
    }
    let cutoff: i64 = db.query_row(
        "SELECT coalesce(max(rowid),0) FROM reviews WHERE repo=?",
        [&repo],
        |r| r.get(0),
    )?;
    for (key, value) in [("last-item", last), ("restored-review", cutoff)] {
        db.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![format!("{key}/{repo}"),value.to_string()])?;
    }
    let initialized = format!("initialized/{repo}");
    db.execute("DELETE FROM settings WHERE key=?", [&initialized])?;
    if let Some(value) = setting(source, &initialized).optional()? {
        db.execute(
            "INSERT INTO settings(key,value) VALUES(?,?)",
            params![initialized, value],
        )?;
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Journal {
    uid: String,
    repo: String,
    assets: Vec<String>,
}

// 只由有效的固定长度记录 ID 构造路径。每个条目在切换前先留存旧文件。
impl Journal {
    fn keys(&self) -> impl Iterator<Item = PathBuf> + '_ {
        std::iter::once(Path::new("repos").join(&self.repo)).chain(
            self.assets
                .iter()
                .map(|asset| Path::new("blobs").join(asset)),
        )
    }

    fn flag(&self) -> String {
        format!("restore/{}", self.uid)
    }

    fn publish(&self, root: &Path, work: &Path) -> R<()> {
        for dir in ["repos", "blobs"] {
            directory(&root.join(dir))?;
            fs::create_dir(work.join("old").join(dir))?;
        }
        for key in self.keys() {
            if let Some(meta) = metadata(&root.join(&key))? {
                ensure!(
                    if key.starts_with("repos") {
                        meta.is_dir()
                    } else {
                        meta.is_file()
                    },
                    "invalid destination"
                );
            }
            flush_tree(&work.join(&key))?;
        }
        fs::write(work.join("intent.json"), encode(self)?)?;
        sync(&work.join("intent.json"))?;
        for path in ["repos", "blobs", "old", ""] {
            sync(&work.join(path))?;
        }
        let pending = root.join(JOURNAL);
        // 自此暂存目录由恢复日志管理。进程异常退出时不能自动删除旧目录。
        fs::rename(work, &pending)?;
        sync(root)?;
        for key in self.keys() {
            let current = root.join(&key);
            let old = pending.join("old").join(&key);
            if metadata(&current)?.is_some() {
                move_file(&current, &old)?;
            }
            move_file(&pending.join(&key), &current)?;
        }
        Ok(())
    }
}

fn metadata(path: &Path) -> R<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn sync(path: &Path) -> R<()> {
    fs::File::open(path)?.sync_all()?;
    Ok(())
}

pub(crate) fn flush_tree(path: &Path) -> R<()> {
    if fs::symlink_metadata(path)?.is_dir() {
        for file in fs::read_dir(path)? {
            flush_tree(&file?.path())?;
        }
    }
    sync(path)
}

fn move_file(from: &Path, to: &Path) -> R<()> {
    fs::rename(from, to)?;
    sync(to.parent().context("missing parent")?)?;
    sync(from.parent().context("missing parent")?)?;
    Ok(())
}

// 事务提交是唯一切换点。未提交时把新文件移回暂存区，再原路归还旧文件。
// 两次 rename 之间再次中断也可继续。清理前整目录改名，避免只删掉半份日志。
pub(crate) fn recover(root: &Path, db: &Connection) -> R<()> {
    let pending = root.join(JOURNAL);
    if metadata(&pending)?.is_none() {
        return Ok(());
    }
    directory(&pending)?;
    directory(&pending.join("old"))?;
    ensure!(
        fs::symlink_metadata(pending.join("intent.json"))?.is_file(),
        "invalid repository restore intent"
    );
    let journal: Journal = serde_json::from_reader(fs::File::open(pending.join("intent.json"))?)?;
    ensure!(
        valid(&journal.uid) && valid(&journal.repo) && journal.assets.iter().all(|key| valid(key)),
        "invalid repository restore intent"
    );
    for parent in ["repos", "blobs", "old/repos", "old/blobs"] {
        directory(&pending.join(parent))?;
    }
    for parent in ["repos", "blobs"] {
        directory(&root.join(parent))?;
    }
    let committed = setting(db, &journal.flag()).optional()?.is_some();
    if !committed {
        for key in journal.keys() {
            let staged = pending.join(&key);
            let current = root.join(&key);
            let old = pending.join("old").join(&key);
            if metadata(&staged)?.is_none() {
                move_file(&current, &staged)?;
            }
            if metadata(&old)?.is_some() {
                ensure!(metadata(&current)?.is_none(), "ambiguous restore state");
                move_file(&old, &current)?;
            }
        }
    }
    let cleanup = tempfile::tempdir_in(root)?;
    fs::rename(&pending, cleanup.path().join("finished"))?;
    sync(root)?;
    if committed {
        db.execute("DELETE FROM settings WHERE key=?", [&journal.flag()])?;
    }
    cleanup.close()?;
    Ok(())
}

pub(crate) fn run(root: &Path, db: &mut Connection, backup: &Path) -> R<()> {
    let mut args = std::env::args_os().skip(3);
    let target = args
        .next()
        .and_then(|s| s.into_string().ok())
        .context("restore-repo BACKUP OWNER/REPO [--replace]")?;
    let replace = match (args.next().as_deref(), args.next()) {
        (None, None) => false,
        (Some(flag), None) if flag == "--replace" => true,
        _ => anyhow::bail!("restore-repo BACKUP OWNER/REPO [--replace]"),
    };
    let repo = auth(db, root, "")?.lookup(&target)?;
    ensure!(
        valid(&repo.id) && repo.deleted == 0,
        "restore an existing active repository"
    );
    let work = tempfile::tempdir_in(root)?;
    let (source, assets) = stage(backup, work.path(), db, &repo)?;
    let journal = Journal {
        uid: id(),
        repo: repo.id.clone(),
        assets,
    };
    let tx = db.transaction()?;
    replace_content(&source, &tx, &repo.id)?;
    drop(source);
    maintenance::verify_one(work.path(), &tx, &repo)?;
    if !replace {
        println!(
            "checked {}/{} ({}) with {} assets, repeat with --replace to restore",
            repo.owner,
            repo.name,
            repo.id,
            journal.assets.len()
        );
        return Ok(());
    }
    tx.execute(
        "INSERT INTO settings(key,value) VALUES(?,'done')",
        [&journal.flag()],
    )?;
    tx.execute("INSERT INTO events(repo,actor,action,detail,number,created) VALUES(?,'local','repository.recovered',?,0,?)",params![repo.id,journal.uid,now()])?;
    tx.execute(
        "INSERT INTO audit_log VALUES(?,'local','repository.recovered',?,?)",
        params![journal.uid, repo.id, now()],
    )?;
    fs::create_dir(work.path().join("old"))?;
    let result = (|| {
        journal.publish(root, work.path())?;
        maintenance::verify_one(root, &tx, &repo)?;
        tx.commit()
    })();
    recover(root, db).context("repository recovery interrupted, rerun verify before starting")?;
    result?;
    println!("restored {}/{} ({})", repo.owner, repo.name, repo.id);
    Ok(())
}
