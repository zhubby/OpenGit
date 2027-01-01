// [INPUT]: 已授权的仓库、引用、派生关系、工作项与删除时的系统保留期
// [OUTPUT]: 含 LFS 的派生与同步、跨仓评审快照与作者更新、引用保留和恢复、分阶段仓库与外置资源校验
// [POS]: 在写事务内只复制指定提交可达对象，所有写引用走统一策略
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, issues, maintenance, merge, repos, store::*};
use git2::{Oid, Repository as Bare};

pub(crate) fn upstream(c: &Ctx, repo: &str) -> R<Option<String>> {
    c.db.query_row("SELECT upstream FROM forks WHERE repo=?", [&repo], |r| {
        r.get(0)
    })
    .optional()
}

fn copy_graph(c: &Ctx, source: &Repository, target: &Repository, roots: &[Oid]) -> R<()> {
    c.writable(&target.id)?;
    let from = Bare::open_bare(git::path(c, source))?;
    let to = Bare::open_bare(git::path(c, target))?;
    let src = from.odb()?;
    let dst = to.odb()?;
    let mut budget = target.quota - maintenance::usage(c, target)?;
    let objects =
        opengit_git_storage::reachable(&from, roots.iter().copied(), &Default::default())?;
    for &oid in &objects {
        if !dst.exists(oid) {
            let (bytes, _) = src.read_header(oid)?;
            budget = budget.checked_sub(i64::try_from(bytes)?).ok_or_else(full)?;
            ensure!(budget >= 0, full());
        }
    }
    crate::lfs::copy(c, source, target, &src, &objects, budget)?;
    for oid in objects {
        if !dst.exists(oid) {
            let obj = src.read(oid)?;
            ensure!(
                dst.write(obj.kind(), obj.data())? == oid,
                blocked("damaged object")
            );
        }
    }
    Ok(())
}

pub fn fork_repository(c: &Ctx, x: ForkSpec) -> R<Repository> {
    c.require("repository:write")?;
    ensure!(c.scope.is_empty() && c.cap >= 5 && !c.service, denied());
    let parent = c.repo(&x.repo, if x.template { 5 } else { 1 })?;
    ensure!(
        upstream(c, &parent.id)?.is_none(),
        blocked("use the original repository")
    );
    let bare = Bare::open_bare(git::path(c, &parent))?;
    let refs = opengit_git_storage::refs(&bare, false)?;
    let fork = repos::create_repository(
        c,
        NewRepo {
            owner: x.owner,
            name: if x.name.is_empty() {
                parent.name.clone()
            } else {
                x.name
            },
            branch: parent.branch.clone(),
            ..Default::default()
        },
    )?;
    let dir = git::path(c, &fork);
    let target = Bare::open_bare(&dir)?;
    let key = format!("refs/heads/{}", parent.branch);
    if x.template {
        let tip = bare.find_commit(*refs.get(&key).ok_or_else(absent)?)?;
        copy_graph(c, &parent, &fork, &[tip.tree_id()])?;
        let author = git2::Signature::now(&c.user, &format!("{}@opengit.invalid", c.user))?;
        target.commit(
            Some(&key),
            &author,
            &author,
            "Initialize from template",
            &target.find_tree(tip.tree_id())?,
            &[],
        )?;
    } else {
        copy_graph(
            c,
            &parent,
            &fork,
            &refs.values().copied().collect::<Vec<_>>(),
        )?;
        for (name, oid) in &refs {
            target.reference(name, *oid, false, "fork")?;
        }
        c.db.execute("INSERT INTO forks VALUES(?,?)", params![fork.id, parent.id])?;
    }
    if refs.contains_key(&key) {
        git::mark_initialized(c, &fork.id)?;
    }
    c.event(
        &fork.id,
        if x.template {
            "template.created"
        } else {
            "fork.created"
        },
        "",
        0,
    )?;
    Ok(fork)
}

pub fn sync_fork(c: &Ctx, x: Repo) -> R<Repository> {
    let fork = c.repo(&x.repo, 3)?;
    let parent = c.repo(&upstream(c, &fork.id)?.ok_or_else(absent)?, 1)?;
    let key = format!("refs/heads/{}", fork.branch);
    let old = git::current_oid(&git::path(c, &fork), &key)?;
    let new = git::exact(
        &git::path(c, &parent),
        &format!("refs/heads/{}", parent.branch),
    )?;
    if new != old {
        copy_graph(c, &parent, &fork, &[new.parse()?])?;
        git::update(c, &fork, git::Change { key, old, new }, 0, None)?;
    }
    Ok(fork)
}

pub fn cross_merge(c: &Ctx, x: CrossSpec) -> R<Item> {
    let mut input = x.item.ok_or_else(|| bad("item"))?;
    let fork = c.repo(&x.source, 3)?;
    let parent = c.repo(&input.repo, 1)?;
    ensure!(
        upstream(c, &fork.id)?.as_deref() == Some(&parent.id),
        denied()
    );
    let head = git::exact(&git::path(c, &fork), &format!("refs/heads/{}", input.head))?;
    let dir = git::path(c, &parent);
    let base = git::exact(&dir, &format!("refs/heads/{}", input.base))?;
    copy_graph(c, &fork, &parent, &[head.parse()?])?;
    ensure!(
        opengit_git::has_changes(&dir, &base, &head)?,
        blocked("no changes")
    );
    // 冒号不是合法的 Git 分支字符。跨仓 MR 固定为已提交的版本。
    input.head = format!("{}:{}", fork.id, input.head);
    let item = issues::create(c, input, true)?;
    merge::record(c, &parent, &item, head, base)?;
    Ok(item)
}

// 只有 MR 作者可以把 Fork 中的新提交公开给上游。禁止上游读者主动拉取私有分支。
pub(crate) fn refresh_cross_merge(c: &Ctx, x: CrossUpdate) -> R<Item> {
    let parent = c.repo(&x.repo, 1)?;
    let item = issues::load(c, &parent.id, x.number)?;
    crate::history::ensure_live_mr(&item)?;
    ensure!(
        item.kind == "mr" && item.state == "open" && !parent.archived,
        blocked("open MR required")
    );
    ensure!(item.author == c.user, denied());
    let (source, branch) = item
        .head
        .split_once(':')
        .ok_or_else(|| bad("cross-repository MR required"))?;
    let fork = c.repo(source, 3)?;
    ensure!(
        upstream(c, &fork.id)?.as_deref() == Some(&parent.id),
        denied()
    );
    let (version, old): (i64,String) = c.db.query_row(
        "SELECT version,head FROM mr_versions WHERE repo=? AND number=? ORDER BY version DESC LIMIT 1",
        params![parent.id,item.number], |row| Ok((row.get(0)?,row.get(1)?))
    )?;
    ensure!(version == x.version, stale());
    let head = git::exact(&git::path(c, &fork), &format!("refs/heads/{branch}"))?;
    ensure!(x.head == head, stale());
    if old == head {
        return Ok(item);
    }
    let dir = git::path(c, &parent);
    let base = git::exact(&dir, &format!("refs/heads/{}", item.base))?;
    copy_graph(c, &fork, &parent, &[head.parse()?])?;
    ensure!(
        opengit_git::has_changes(&dir, &base, &head)?,
        blocked("no changes")
    );
    merge::record(c, &parent, &item, head, base)?;
    if merge::dequeue(c, &parent.id, item.number)? > 0 {
        c.event(
            &parent.id,
            "merge.cancelled",
            "snapshot updated",
            item.number,
        )?;
    }
    issues::save(c, item, "mr.refreshed")
}

fn verify_target(c: &Ctx, repo: &str) -> R<Repository> {
    c.authorize("verify_repository")?;
    let r = c.repo(repo, 1)?;
    ensure!(r.role >= 4, denied());
    c.writable(&r.id)?;
    Ok(r)
}

pub(crate) async fn verify_repository(
    app: &App,
    req: Request<Repo>,
) -> Result<Response<Empty>, Status> {
    app.peer(&req)?;
    let repo = req.get_ref().repo.clone();
    let (id, remote) = app
        .execute(bearer(&req)?, true, move |c| {
            let r = verify_target(c, &repo)?;
            let remote = crate::object_storage::batch(c.root, c.db, &r.id)?;
            Ok((r.id, remote))
        })
        .await?;
    remote.read(None).await.map_err(status)?;
    app.rpc_scoped(
        req,
        "verify_repository",
        move |c, x| {
            let r = verify_target(c, &x.repo)?;
            ensure!(r.id == id, stale());
            remote.unchanged(c.db, &r.id)?;
            maintenance::verify_one(c.root, c.db, &r)?;
            Ok(Empty {})
        },
        None,
    )
    .await
}

fn pin(name: &str, oid: &str) -> String {
    format!("refs/opengit/recycle/{}/{oid}", hash(name))
}

pub(crate) fn retain(c: &Ctx, r: &Repository, change: &git::Change) -> R<()> {
    // 原生推送和启动恢复的日志回放没有 App，统一读取当前事务中的配置。
    let days = i64::from(
        crate::system_settings::load(c.db)?
            .ref_retention_days
            .unwrap_or(30),
    );
    Bare::open_bare(git::path(c, r))?.reference(
        &pin(&change.key, &change.old),
        change.old.parse()?,
        true,
        "recycle",
    )?;
    c.db.execute("INSERT INTO recycle VALUES(?,?,?,?) ON CONFLICT(repo,name,oid) DO UPDATE SET expires=excluded.expires",params![r.id,change.key,change.old,now()+days*86400])?;
    Ok(())
}
pub(crate) fn expire(db: &Connection, id: &str, dir: &Path) -> R<()> {
    let bare = Bare::open_bare(dir)?;
    let time = now();
    for (name, oid) in list(
        db,
        "SELECT name,oid FROM recycle WHERE repo=? AND expires<=?",
        params![id, time],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )? {
        match bare.find_reference(&pin(&name, &oid)) {
            Ok(mut v) => v.delete()?,
            Err(e) if e.code() == git2::ErrorCode::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    db.execute(
        "DELETE FROM recycle WHERE repo=? AND expires<=?",
        params![id, time],
    )?;
    Ok(())
}
pub fn list_deleted_refs(c: &Ctx, x: Repo) -> R<DeletedRefs> {
    let r = c.repo(&x.repo, 4)?;
    let refs = list(
        c.db,
        "SELECT name,oid,expires FROM recycle WHERE repo=? AND expires>? ORDER BY expires DESC,name,oid LIMIT 500",
        params![r.id, now()],
        |row| {
            Ok(DeletedRef {
                name: row.get(0)?,
                oid: row.get(1)?,
                expires: row.get(2)?,
            })
        },
    )?;
    Ok(DeletedRefs { refs })
}
pub fn restore_ref(c: &Ctx, x: RefChange) -> R<Commit> {
    let r = c.repo(&x.repo, 4)?;
    ensure!(
        x.expected.is_empty() && git::oid(&x.target),
        bad("target oid required")
    );
    c.db.query_row(
        "SELECT 1 FROM recycle WHERE repo=? AND name=? AND oid=? AND expires>?",
        params![r.id, x.name, x.target, now()],
        |_| Ok(()),
    )?;
    let bare = Bare::open_bare(git::path(c, &r))?;
    ensure!(
        bare.refname_to_id(&pin(&x.name, &x.target))?.to_string() == x.target,
        stale()
    );
    git::update(
        c,
        &r,
        git::Change {
            key: x.name.clone(),
            old: git::ZERO.into(),
            new: x.target.clone(),
        },
        0,
        None,
    )?;
    c.db.execute(
        "UPDATE recycle SET expires=0 WHERE repo=? AND name=? AND oid=?",
        params![r.id, x.name, x.target],
    )?;
    Ok(Commit { oid: x.target })
}
