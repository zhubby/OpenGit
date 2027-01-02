// [INPUT]: 仓库角色、git2 对象库、导入授权、空仓版本和写入意图与在线磁盘预留
// [OUTPUT]: 引用读取、站点身份快进校验、发布标签锁定、按批复用写入规则和已核验的提交差异、按仓提交隔离包、提交后唤醒 Webhook 和邮件投递、单仓恢复和引用更新中断核对
// [POS]: 协议推送与业务写入共享路径检查，取得审计顺序锁后复核传输取消信号，业务写入与在线备份协调日志清理
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use git2::{Oid, Repository as Bare};
use opengit_git_storage::{Quarantine, refs};
use std::sync::atomic::{AtomicBool, Ordering};
pub const ZERO: &str = "0000000000000000000000000000000000000000";
pub fn path(c: &Ctx, r: &Repository) -> PathBuf {
    c.root.join("repos").join(&r.id)
}
pub fn oid(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
pub fn reference(key: &str) -> R<()> {
    ensure!(
        (key.starts_with("refs/heads/")
            || key.starts_with("refs/tags/")
            || key.starts_with("refs/notes/"))
            && key.len() < 512
            && !key.contains('\0')
            && git2::Reference::is_valid_name(key),
        bad("invalid ref")
    );
    Ok(())
}
pub fn init(c: &Ctx, r: &Repository, readme: bool) -> R<()> {
    reference(&format!("refs/heads/{}", r.branch))?;
    let tmp = tempfile::tempdir_in(c.root.join("tmp"))?;
    opengit_git::init(tmp.path(), &r.branch, readme.then_some(r.name.as_str()))?;
    fs::rename(tmp.path(), path(c, r))?;
    Ok(())
}
pub fn current_oid(dir: &Path, key: &str) -> R<String> {
    reference(key)?;
    Ok(opengit_git::current(&Bare::open_bare(dir)?, key)?.to_string())
}
pub fn exact(dir: &Path, key: &str) -> R<String> {
    let oid = current_oid(dir, key)?;
    ensure!(oid != ZERO, absent());
    Ok(oid)
}
pub(crate) fn validate_revision(rev: &str) -> R<()> {
    if !rev.is_empty() && rev != "HEAD" && !oid(rev) {
        reference(&if rev.starts_with("refs/") {
            rev.to_owned()
        } else {
            format!("refs/heads/{rev}")
        })?;
    }
    Ok(())
}
pub fn resolve(dir: &Path, rev: &str) -> R<String> {
    validate_revision(rev)?;
    opengit_git::resolve(dir, rev).map_err(|_| absent())
}
#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct Change {
    pub key: String,
    pub old: String,
    pub new: String,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Pending {
    uid: String,
    actor: String,
    changes: Vec<Change>,
    merge: i64,
}

// 原生推送由 Session 持有 app.writes 直至清理完成。业务事务没有 Session，
// 提交会释放数据库屏障，需让备份等到这些事务清理完日志再检查目录。
#[derive(Default)]
pub(crate) struct RefJournals(std::sync::RwLock<()>);

impl RefJournals {
    pub(crate) fn commit(&self, root: &Path, repo: &str, commit: impl FnOnce() -> R<()>) -> R<()> {
        // 双方都先取数据库锁。不同仓库可并行清理，提交失败则保留日志供恢复。
        let _cleanup = self.0.read().map_err(|_| full())?;
        commit()?;
        // 事务已提交，删除失败时继续让后续写入和备份拒绝未决日志。
        let _ = fs::remove_file(root.join("pending").join(repo));
        Ok(())
    }

    // 调用者已持有数据库全局写屏障，不会再有新的引用事务进入提交。
    pub(crate) fn ensure_clean(&self, root: &Path) -> R<()> {
        let _scan = self.0.write().map_err(|_| full())?;
        ensure!(
            fs::read_dir(root.join("pending"))?.next().is_none(),
            blocked("recovery required")
        );
        Ok(())
    }
}

fn intent(c: &Ctx, r: &Repository, changes: Vec<Change>, merge: i64) -> R<()> {
    let mut f = tempfile::NamedTempFile::new_in(c.root.join("tmp"))?;
    serde_json::to_writer(
        &mut f,
        &Pending {
            uid: id(),
            actor: c.user.clone(),
            changes,
            merge,
        },
    )?;
    f.as_file().sync_all()?;
    let parent = c.root.join("pending");
    f.persist_noclobber(parent.join(&r.id))?;
    fs::File::open(parent)?.sync_all()?;
    Ok(())
}
pub fn allow_direct_update(r: &Repository, key: &str, old: &str) -> R<()> {
    // 空仓库允许首次建立默认分支。已有默认分支遵循 MR 规则。
    if old != ZERO && key.strip_prefix("refs/heads/") == Some(r.branch.as_str()) {
        ensure!(
            !r.rules.as_ref().is_some_and(|rules| rules.require_mr),
            blocked("merge request required")
        );
    }
    Ok(())
}
pub(crate) fn published_tag(c: &Ctx, r: &Repository, tag: &str) -> R<bool> {
    c.db.query_row(c.db.dialect("SELECT EXISTS(SELECT 1 FROM releases WHERE repo=? AND tag=? AND json_extract(body,'$.published')>0)", "SELECT EXISTS(SELECT 1 FROM releases WHERE repo=? AND tag=? AND (body::jsonb->>'published')::bigint>0)"),params![r.id,tag],|row|row.get(0))
}
fn policy(c: &Ctx, r: &Repository, v: &Change, objects: &Bare) -> R<()> {
    reference(&v.key)?;
    ensure!(oid(&v.old) && oid(&v.new), bad("oid"));
    crate::policy::direct(c, r, v, objects)?;
    // receive-pack does not transmit the client's --force flag. Check the
    // object graph including the quarantined pack before publishing any refs.
    if c.mapped() && v.old != ZERO && v.new != ZERO && v.old != v.new {
        ensure!(
            !v.key.starts_with("refs/tags/")
                && objects.graph_descendant_of(Oid::from_str(&v.new)?, Oid::from_str(&v.old)?)?,
            blocked("site push requires fast-forward")
        );
    }
    let rules = r.rules.as_ref().unwrap();
    if let Some(tag) = v.key.strip_prefix("refs/tags/") {
        ensure!(!rules.protect_tags || r.role >= 4, denied());
        ensure!(!published_tag(c, r, tag)?, blocked("released tag"));
    } else if v.key == format!("refs/heads/{}", r.branch) {
        ensure!(v.new != ZERO, blocked("default branch"));
        if v.old != ZERO {
            allow_direct_update(r, &v.key, &v.old)?;
            ensure!(
                v.old == v.new
                    || objects
                        .graph_descendant_of(Oid::from_str(&v.new)?, Oid::from_str(&v.old)?)?,
                blocked("non fast-forward")
            );
        }
    }
    Ok(())
}

fn commit(
    c: &Ctx,
    r: &Repository,
    changes: Vec<Change>,
    merge: i64,
    verify: Option<(&str, &str)>,
    staged: Option<(&Quarantine, &Bare)>,
    cancelled: Option<&AtomicBool>,
) -> R<()> {
    let dir = path(c, r);
    let repo = Bare::open_bare(&dir)?;
    let expected = if let Some((key, oid)) = verify {
        reference(key)?;
        Some((key, Oid::from_str(oid)?))
    } else {
        None
    };
    let mut ops = Vec::new();
    for v in &changes {
        reference(&v.key)?;
        ensure!(oid(&v.old) && oid(&v.new), bad("oid"));
        let old = Oid::from_str(&v.old)?;
        ensure!(opengit_git::current(&repo, &v.key)? == old, stale());
        ops.push((v.key.as_str(), old, Oid::from_str(&v.new)?));
    }
    let objects = staged.map_or(&repo, |(_, objects)| objects);
    // 仓库写事务阻止权限变更。只在本次事务内复用当前账号的适用规则。
    let rules = crate::path_rules::all_applicable(c, r, "write")?;
    let mut revisions = crate::path_rules::RevisionChecks::new(&rules, objects, changes.len() > 1);
    for v in &changes {
        if (v.key.starts_with("refs/heads/") || v.key.starts_with("refs/notes/")) && v.new != ZERO {
            objects.find_commit(Oid::from_str(&v.new)?)?;
        }
        if merge == 0 {
            policy(c, r, v, objects)?;
        }
        revisions.check(&v.old, &v.new)?;
    }
    if staged.is_some() {
        // 隔离目录在仓库内，usage 已计入收到的 pack 与索引。
        ensure!(crate::maintenance::usage(c, r)? <= r.quota, full());
    }
    // 事件锁超时必须发生在引用、隔离包和未决日志落盘之前。
    c.lock_events()?;
    ensure!(
        !cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)),
        blocked("cancelled")
    );
    // 缺少锁时可以直接重试。开始提交后若失败，保留日志逐条核对实际引用。
    opengit_git::apply(&repo, &ops, expected, || {
        if let Some((stage, _)) = staged {
            stage.promote(&dir)?;
            repo.odb()?.refresh()?;
        }
        intent(c, r, changes.clone(), merge)
    })?;
    finish(c, r)
}
pub fn update(
    c: &Ctx,
    r: &Repository,
    v: Change,
    merge: i64,
    verify: Option<(&str, &str)>,
) -> R<()> {
    c.writable(&r.id)?;
    commit(c, r, vec![v], merge, verify, None, None)
}

pub fn publish(
    app: &App,
    digest: &str,
    id: &str,
    updates: &[opengit_git_protocol::Update],
    stage: Option<&Quarantine>,
    options: &[String],
    cancelled: &AtomicBool,
) -> R<()> {
    let root = app.root.as_path();
    // Session 已持有单仓写锁。遍历对象图期间允许其他仓库提交事务。
    let isolated = if let Some(stage) = stage {
        let repo = Bare::open_bare(root.join("repos").join(id))?;
        let targets = updates
            .iter()
            .map(|u| u.new)
            .filter(|id| !id.is_zero())
            .collect::<Vec<_>>();
        Some(stage.validate(&repo, &targets)?)
    } else {
        None
    };
    let mut db = connect(root)?;
    let tx = db.begin(crate::database::Mode::Repository)?;
    tx.lock_repository(id)?;
    let (digest, permit) = app.imports.resolve(digest);
    let c = auth(&tx, root, &digest)?;
    c.require_any(&["git:write", "code:write"])?;
    app.check_space(root, 0)?;
    let r = c.repo(id, 3)?;
    c.writable(id)?;
    let mut import_versions = options
        .iter()
        .filter_map(|option| option.strip_prefix("opengit.import-empty="));
    if let Some(version) = import_versions.next() {
        ensure!(
            import_versions.next().is_none(),
            bad("duplicate import option")
        );
        let expected: i64 = version.parse().map_err(|_| bad("invalid import version"))?;
        ensure!(
            !r.public && !r.archived && r.transfer_to.is_empty(),
            denied()
        );
        ensure!(r.version == expected, stale());
        ensure!(
            updates.iter().all(|update| update.old.is_zero())
                && refs(&Bare::open_bare(path(&c, &r))?, false)?.is_empty(),
            stale()
        );
    }
    if let Some(grant) = &permit {
        grant.publish(&c, &r, updates, options)?;
    }
    let changes = updates
        .iter()
        .map(|u| Change {
            key: u.key.clone(),
            old: u.old.to_string(),
            new: u.new.to_string(),
        })
        .collect();
    commit(
        &c,
        &r,
        changes,
        0,
        None,
        stage.zip(isolated.as_ref()),
        Some(cancelled),
    )?;
    if !options.is_empty() {
        c.event(id, "push.options", &encode(&options)?, 0)?;
    }
    drop(c);
    tx.commit()?;
    app.webhook_wake.notify_one();
    app.mail_wake.notify_one();
    if let Some(grant) = permit {
        grant.consume();
    }
    fs::remove_file(root.join("pending").join(id))?;
    Ok(())
}
pub(crate) fn mark_initialized(c: &Ctx, id: &str) -> R<()> {
    c.db.execute(
        "INSERT INTO settings VALUES(?, '1') ON CONFLICT DO NOTHING",
        [&format!("initialized/{id}")],
    )?;
    Ok(())
}
pub fn finish(c: &Ctx, r: &Repository) -> R<()> {
    let file = c.root.join("pending").join(&r.id);
    if !file.exists() {
        return Ok(());
    }
    let p: Pending = serde_json::from_reader(fs::File::open(file)?)?;
    if c.db.execute(
        "INSERT INTO settings VALUES(?, 'done') ON CONFLICT DO NOTHING",
        [&format!("op/{}", p.uid)],
    )? == 1
    {
        let actor = Ctx {
            user: p.actor,
            ..auth(c.db, c.root, "")?
        };
        crate::merge::snapshot_changes(&actor, r, &p.changes, p.merge)?;
        for change in p.changes {
            let actual = current_oid(&path(c, r), &change.key)?;
            if actual == change.new {
                if change.key == format!("refs/heads/{}", r.branch) {
                    mark_initialized(c, &r.id)?;
                }
                if change.new == ZERO && change.old != ZERO {
                    crate::collaboration::retain(&actor, r, &change)?;
                }
                actor.event(&r.id, "push", &encode(&change)?, 0)?;
                if change.key == format!("refs/heads/{}", r.branch) && change.new != ZERO {
                    crate::platform_tasks::enqueue_search_index(&actor, r, &change.new)?;
                }
                if p.merge > 0 {
                    crate::merge::complete(&actor, r, p.merge, &actual)?;
                }
            } else {
                ensure!(actual == change.old, blocked("ambiguous ref"));
            }
        }
    }
    *c.journal.borrow_mut() = r.id.clone();
    Ok(())
}
pub fn recover(root: &Path, db: &mut Connection) -> R<()> {
    crate::restore_repo::recover(root, db)?;
    for id in list(db, "SELECT id FROM repos", [], |r| r.get::<_, String>(0))? {
        let dir = root.join("repos").join(id);
        if dir.is_dir() {
            opengit_git_storage::cleanup(&dir)?;
        }
    }
    for entry in fs::read_dir(root.join("pending"))? {
        let file = entry?.path();
        let key = file.file_name().unwrap().to_string_lossy();
        let tx = db.transaction()?;
        let c = auth(&tx, root, "")?;
        let r = c.lookup(&key)?;
        finish(&c, &r)?;
        drop(c);
        tx.commit()?;
        fs::remove_file(file)?;
    }
    Ok(())
}
pub fn check_revocation(c: &Ctx, login: &str) -> R<()> {
    for entry in fs::read_dir(c.root.join("pending"))? {
        let f = match fs::File::open(entry?.path()) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        let p: Pending = serde_json::from_reader(f)?;
        ensure!(p.actor != login, Status::aborted("retry after ref update"));
    }
    Ok(())
}

#[cfg(test)]
mod journal_tests {
    use super::*;
    use std::sync::{Barrier, TryLockError};

    #[test]
    fn backup_waits_for_commit_cleanup() -> R<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        fs::create_dir(root.join("pending"))?;
        let marker = root.join("pending/repo");
        fs::write(&marker, b"intent")?;
        let journals = RefJournals::default();
        let committed = Barrier::new(2);
        std::thread::scope(|scope| {
            let backup = scope.spawn(|| {
                committed.wait();
                journals.ensure_clean(root)
            });
            journals.commit(root, "repo", || {
                // 模拟数据库已经释放写屏障，提交调用尚未返回。此时日志必然还在，
                // 备份必须等到清理结束，不能把它判作中断的写入。
                committed.wait();
                assert!(marker.exists());
                assert!(matches!(
                    journals.0.try_write(),
                    Err(TryLockError::WouldBlock)
                ));
                Ok(())
            })?;
            backup.join().unwrap()
        })?;
        assert!(!marker.exists());
        Ok(())
    }

    #[test]
    fn backup_rejects_failed_commit_or_cleanup() -> R<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        fs::create_dir(root.join("pending"))?;
        let marker = root.join("pending/repo");
        let journals = RefJournals::default();
        fs::write(&marker, b"intent")?;
        assert!(journals.commit(root, "repo", || Err(stale())).is_err());
        assert_eq!(fs::read(&marker)?, b"intent");
        let rejected = || {
            let error = status(journals.ensure_clean(root).unwrap_err());
            assert_eq!(error.code(), tonic::Code::FailedPrecondition);
            assert_eq!(error.message(), "recovery required");
        };
        rejected();
        fs::remove_file(&marker)?;
        // 用目录模拟 remove_file 失败，不依赖当前进程的文件权限。
        fs::create_dir(&marker)?;
        journals.commit(root, "repo", || Ok(()))?;
        rejected();
        Ok(())
    }
}
