// [INPUT]: 完整实例管理员、仓库目录筛选条件、稳定 ID、版本与确认名称
// [OUTPUT]: 跨所有者仓库摘要、建仓、资料变更、归档、软删除与恢复
// [POS]: 管理目录与普通仓库访问分离，写入共用仓库维护屏障、事件和生命周期逻辑
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{repos, store::*};

fn administrator(c: &Ctx) -> R<()> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    Ok(())
}

fn summary(r: Repository) -> AdminRepository {
    AdminRepository {
        id: r.id,
        owner: r.owner,
        name: r.name,
        description: r.description,
        public: r.public,
        branch: r.branch,
        archived: r.archived,
        deleted: r.deleted,
        version: r.version,
        can_read: r.deleted == 0 && r.role > 0,
    }
}

pub(crate) fn admin_list_repositories(c: &Ctx, x: AdminRepositoryQuery) -> R<AdminRepositories> {
    administrator(c)?;
    ensure!(
        x.after >= 0 && x.query.len() <= 200 && !x.query.contains('\0'),
        bad("repository query")
    );
    ensure!(
        matches!(x.state.as_str(), "" | "active" | "archived" | "deleted"),
        bad("repository state")
    );
    let owner = if x.owner.is_empty() {
        String::new()
    } else {
        name(&x.owner)?
    };
    let size = limit(x.limit);
    let mut rows = list(
        c.db,
        c.db.dialect(
            "SELECT rowid,body FROM repos WHERE rowid>?1 AND (?2='' OR owner=?2)
         AND instr(owner||'/'||name,?3)>0
         AND (coalesce(json_extract(body,'$.deleted'),0)>0)=?4
         AND (?5 OR coalesce(json_extract(body,'$.archived'),0)=?6)
         ORDER BY rowid LIMIT ?7",
            "SELECT rowid,body FROM repos WHERE rowid>$1 AND ($2='' OR owner=$2)
         AND strpos(owner||'/'||name,$3)>0
         AND (coalesce((body::jsonb->>'deleted')::bigint,0)>0)=$4
         AND ($5 OR coalesce((body::jsonb->>'archived')::boolean,false)=$6)
         ORDER BY rowid LIMIT $7",
        ),
        params![
            x.after,
            owner,
            x.query.to_ascii_lowercase(),
            x.state == "deleted",
            x.state.is_empty() || x.state == "deleted",
            x.state == "archived",
            size + 1
        ],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    )?;
    let more = rows.len() > size as usize;
    rows.truncate(size as usize);
    let next_after = if more {
        rows.last().map_or(0, |r| r.0)
    } else {
        0
    };
    let mut repositories = Vec::with_capacity(rows.len());
    for (_, body) in rows {
        let mut repo: Repository = decode(&body)?;
        // 持久化的角色来自上次写入者，链接必须按当前身份重新判定。
        c.access(&mut repo)?;
        repositories.push(summary(repo));
    }
    Ok(AdminRepositories {
        repositories,
        next_after,
    })
}

fn description(text: &str) -> R<()> {
    ensure!(
        text.len() <= 4096 && !text.contains('\0'),
        bad("repository description")
    );
    Ok(())
}

pub(crate) fn admin_create_repository(c: &Ctx, x: NewRepo) -> R<AdminRepository> {
    administrator(c)?;
    let owner = name(&x.owner)?;
    description(&x.description)?;
    ensure!(x.branch.len() <= 240, bad("repository branch"));
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind IN ('user','org') AND NOT disabled",
        [&owner],
        |_| Ok(()),
    )?;
    Ok(summary(repos::insert_repository(c, x, owner)?))
}

fn target(c: &Ctx, id: &str, version: i64) -> R<Repository> {
    administrator(c)?;
    ensure!(
        version > 0 && id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        bad("repository id and version")
    );
    let repo = c.lookup(id)?;
    ensure!(repo.version == version, stale());
    c.protect(&repo.id)?;
    c.writable(&repo.id)?;
    Ok(repo)
}

pub(crate) fn admin_update_repository(c: &Ctx, x: AdminRepositoryPatch) -> R<AdminRepository> {
    let repo = target(c, &x.repo, x.version)?;
    ensure!(repo.deleted == 0, absent());
    let changes = x.name.is_some() || x.description.is_some() || x.public.is_some();
    ensure!(changes != x.archived.is_some(), bad("repository operation"));
    ensure!(
        !repo.archived || x.archived == Some(false),
        blocked("archived")
    );
    if let Some(text) = &x.description {
        description(text)?;
    }
    let patch = RepoPatch {
        name: x.name,
        description: x.description,
        public: x.public,
        archived: x.archived,
        ..Default::default()
    };
    Ok(summary(repos::apply_patch(c, repo, patch)?))
}

pub(crate) fn admin_set_repository_deleted(
    c: &Ctx,
    x: AdminRepositoryDeletion,
) -> R<AdminRepository> {
    let repo = target(c, &x.repo, x.version)?;
    ensure!(
        x.confirm_name == format!("{}/{}", repo.owner, repo.name),
        bad("repository confirmation")
    );
    let delete = x.deleted.ok_or_else(|| bad("missing repository action"))?;
    ensure!(delete == (repo.deleted == 0), stale());
    Ok(summary(if delete {
        repos::soft_delete(c, repo)?
    } else {
        repos::restore(c, repo)?
    }))
}
