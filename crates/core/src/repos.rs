// [INPUT]: 未删除的用户和组织、仓库表和 Git 裸仓库
// [OUTPUT]: 普通与管理员入口共用仓库生命周期写入、按 ID 或所有者与名称定位仓库、原生和站点项目授权、只读摘要、维护互斥、规则、转移及删除时撤销外发订阅、清除与历史评审编号保留
// [POS]: 代码、协作、订阅与附件共享可见性判定
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, identity::owns, store::*};
impl Ctx<'_> {
    pub fn lookup(&self, key: &str) -> R<Repository> {
        // 仓库 ID 不含斜杠。分别使用现有唯一索引，避免每次授权时拼接并扫描所有路径。
        let key = key.to_ascii_lowercase();
        let read = |r: &Row| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?));
        let (body, cursor) = if let Some((owner, name)) = key.split_once('/') {
            self.db.query_row(
                "SELECT body,rowid FROM repos WHERE owner=? AND name=?",
                params![owner, name],
                read,
            )?
        } else {
            self.db
                .query_row("SELECT body,rowid FROM repos WHERE id=?", [&key], read)?
        };
        let mut repo: Repository = decode(&body)?;
        repo.cursor = cursor;
        Ok(repo)
    }
    pub(crate) fn git_repo(&self, key: &str, min: i64) -> R<Repository> {
        if key.contains('/') {
            let id: String = self.db.query_row(
                "SELECT id FROM paths WHERE path=?",
                [&key.to_ascii_lowercase()],
                |r| r.get(0),
            )?;
            self.repo(&id, min)
        } else {
            self.repo(key, min)
        }
    }
    pub fn access(&self, r: &mut Repository) -> R<()> {
        // Only an authenticated, project-scoped site credential can use the
        // managed role. Native credentials never inherit it by login.
        let site_role = if self.mapped() && self.scope == r.id && !self.scope.is_empty() {
            self.cap
        } else {
            0
        };
        self.access_with_site_role(r, site_role)
    }
    pub(crate) fn access_with_site_role(&self, r: &mut Repository, site_role: i64) -> R<()> {
        r.role = 0;
        r.sources.clear();
        if !self.scope.is_empty() && self.scope != r.id {
            return Ok(());
        }
        if let Some(upstream) = crate::collaboration::upstream(self, &r.id)? {
            let mut parent = self.lookup(&upstream)?;
            let actor = Ctx {
                user: self.user.clone(),
                cap: 5,
                ..auth(self.db, self.root, "")?
            };
            actor.access(&mut parent)?;
            if parent.deleted > 0 || parent.role == 0 {
                return Ok(());
            }
        }
        if site_role > 0 {
            r.role = site_role.min(self.cap);
            r.sources.push("site".into());
            return Ok(());
        }
        if crate::site_users::created_by_site(self, &r.id)? {
            r.role = 1;
            r.sources.push("site".into());
        }
        if r.public {
            r.role = 1;
            r.sources.push("public".into());
        }
        if owns(self, &r.owner)? {
            r.role = 5;
            r.sources.push("owner".into());
        }
        for (team, role) in crate::teams::grants(self, r)? {
            r.role = r.role.max(role);
            r.sources.push(if team.is_empty() {
                "direct".into()
            } else if team == "org/default" {
                team
            } else {
                format!("team/{team}")
            });
        }
        r.role = r.role.min(self.cap);
        Ok(())
    }
    pub fn repo(&self, key: &str, min: i64) -> R<Repository> {
        let mut r = self.lookup(key)?;
        self.access(&mut r)?;
        ensure!(r.role > 0 && r.deleted == 0, absent());
        ensure!(r.role >= min, denied());
        if min > 1 {
            ensure!(!r.archived, blocked("archived"));
        }
        self.protect(&r.id)?;
        *self.resource.borrow_mut() = r.id.clone();
        Ok(r)
    }
}
fn save(c: &Ctx, mut r: Repository, event: &str) -> R<Repository> {
    r.version += 1;
    c.db.execute(
        "UPDATE repos SET owner=?,name=?,body=? WHERE id=?",
        params![r.owner, r.name, encode(&r)?, r.id],
    )?;
    c.event(&r.id, event, &format!("{}/{}", r.owner, r.name), 0)?;
    c.access(&mut r)?;
    *c.resource.borrow_mut() = r.id.clone();
    Ok(r)
}
fn reserve(c: &Ctx, r: &Repository) -> R<()> {
    let path = format!("{}/{}", r.owner, r.name);
    if c.db
        .query_row("SELECT id FROM paths WHERE path=?", [&path], |row| {
            row.get::<_, String>(0)
        })
        .optional()?
        .as_ref()
        == Some(&r.id)
    {
        return Ok(());
    }
    c.db.execute(
        "INSERT INTO paths VALUES(?,?)",
        params![format!("{}/{}", r.owner, r.name), r.id],
    )?;
    Ok(())
}
pub fn create_repository(c: &Ctx, x: NewRepo) -> R<Repository> {
    ensure!(c.scope.is_empty() && c.cap >= 5 && !c.service, denied());
    let owner = if x.owner.is_empty() {
        c.user.clone()
    } else {
        name(&x.owner)?
    };
    if c.mapped() {
        crate::site_users::check_create(c, &owner)?;
    } else {
        c.require("repository:write")?;
    }
    ensure!(owns(c, &owner)?, denied());
    insert_repository(c, x, owner)
}

pub(super) fn insert_repository(c: &Ctx, x: NewRepo, owner: String) -> R<Repository> {
    let mut r = Repository {
        id: id(),
        owner,
        name: name(&x.name)?,
        description: x.description,
        public: x.public,
        branch: if x.branch.is_empty() {
            "main".into()
        } else {
            x.branch
        },
        rules: Some(Default::default()),
        quota: 10 * 1024 * 1024 * 1024,
        ..Default::default()
    };
    git::reference(&format!("refs/heads/{}", r.branch))?;
    reserve(c, &r)?;
    r.cursor = c.db.query_row(
        "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?) RETURNING rowid",
        params![r.id, r.owner, r.name, "{}"],
        |row| row.get(0),
    )?;
    crate::site_users::record_project(c, &r.id)?;
    git::init(c, &r, x.readme)?;
    if x.readme {
        git::mark_initialized(c, &r.id)?;
    }
    save(c, r, "repository.created")
}
pub fn get_repository(c: &Ctx, x: Repo) -> R<Repository> {
    let mut repo = c.repo(&x.repo, 1)?;
    crate::repository_summary::populate(c, std::slice::from_mut(&mut repo))?;
    Ok(repo)
}
pub fn list_repositories(c: &Ctx, x: Page) -> R<Repositories> {
    let mut page = visible_repositories(c, x)?;
    crate::repository_summary::populate(c, &mut page.repositories)?;
    Ok(page)
}
pub(crate) fn visible_repositories(c: &Ctx, x: Page) -> R<Repositories> {
    let mut out = Repositories::default();
    let query = x.query.to_ascii_lowercase();
    let mut cursor = x.after;
    loop {
        let page=list(c.db,c.db.dialect(
        "SELECT rowid,body FROM repos WHERE rowid>? AND instr(owner||'/'||name,?)>0 ORDER BY rowid LIMIT 200",
        "SELECT rowid,body FROM repos WHERE rowid>? AND strpos(owner||'/'||name,?)>0 ORDER BY rowid LIMIT 200"),
        params![cursor,query], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?;
        if page.is_empty() {
            break;
        }
        for (id, body) in page {
            let mut r: Repository = decode(&body)?;
            cursor = id;
            r.cursor = id;
            c.access(&mut r)?;
            if (x.deleted && r.deleted > 0 && r.role == 5)
                || (!x.deleted && r.deleted == 0 && r.role > 0)
            {
                out.repositories.push(r);
            }
            if out.repositories.len() >= limit(x.limit) as usize {
                return Ok(out);
            }
        }
    }
    Ok(out)
}
pub fn update_repository(c: &Ctx, x: RepoPatch) -> R<Repository> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(r.role >= 4, denied());
    ensure!(r.version == x.version, stale());
    c.writable(&r.id)?;
    if r.archived {
        ensure!(x.archived == Some(false), blocked("archived"));
    }
    if x.archived.is_some() || x.public.is_some() || x.name.is_some() || x.branch.is_some() {
        ensure!(r.role == 5, denied());
    }
    apply_patch(c, r, x)
}

pub(super) fn apply_patch(c: &Ctx, mut r: Repository, x: RepoPatch) -> R<Repository> {
    if let Some(v) = x.archived {
        r.archived = v;
    }
    if let Some(v) = x.public {
        r.public = v;
    }
    if let Some(v) = x.description {
        r.description = v;
    }
    if let Some(v) = x.topics {
        r.topics = v.values;
    }
    if let Some(v) = x.quota {
        ensure!(c.admin && v > 0, denied());
        r.quota = v;
    }
    if let Some(v) = x.name {
        let n = name(&v)?;
        if r.name != n {
            r.name = n;
            reserve(c, &r)?;
        }
    }
    if let Some(v) = x.branch {
        let dir = git::path(c, &r);
        let target = format!("refs/heads/{v}");
        git::reference(&target)?;
        git::resolve(&dir, &target)?;
        git2::Repository::open_bare(&dir)?.set_head(&target)?;
        r.branch = v;
        git::mark_initialized(c, &r.id)?;
    }
    save(c, r, "repository.updated")
}
pub fn transfer_repository(c: &Ctx, x: Transfer) -> R<Repository> {
    c.require("repository:write")?;
    ensure!(c.scope.is_empty() && c.cap >= 5 && !c.service, denied());
    let target = name(&x.owner)?;
    let mut r = c.lookup(&x.repo)?;
    // 接收方在转移完成前不需要读取权限。其他调用者先按可见性鉴权。
    if x.accept {
        ensure!(r.transfer_to == target && owns(c, &target)?, absent());
    } else {
        c.access(&mut r)?;
        ensure!(r.role > 0 && r.deleted == 0, absent());
        ensure!(owns(c, &r.owner)?, denied());
    }
    ensure!(
        r.deleted == 0 && !r.archived && r.owner != target,
        blocked("unavailable")
    );
    c.writable(&r.id)?;
    if x.accept {
        ensure!(
            crate::collaboration::upstream(c, &r.id)?.is_none(),
            blocked("cannot transfer fork")
        );
        crate::keys::revoke_deploy_keys(c, &r.id)?;
        c.db.execute("DELETE FROM webhooks WHERE repo=?", [&r.id])?;
        r.owner = target;
        r.transfer_to.clear();
        reserve(c, &r)?;
        c.db.execute("DELETE FROM site_project_members WHERE repo=?", [&r.id])?;
        c.db.execute("DELETE FROM site_projects WHERE repo=?", [&r.id])?;
        c.db.execute("DELETE FROM grants WHERE repo=?", [&r.id])?;
        c.db.execute("DELETE FROM tokens WHERE repo=?", [&r.id])?;
        r.public = false;
    } else {
        c.db.query_row(
            "SELECT 1 FROM principals WHERE name=? AND kind IN ('user','org')",
            [&target],
            |_| Ok(()),
        )?;
        r.transfer_to = target;
    }
    save(c, r, "repository.transfer")
}
pub fn set_collaborator(c: &Ctx, x: Grant) -> R<Empty> {
    let r = c.repo(&x.repo, 5)?;
    ensure!(!c.root.join("pending").join(&r.id).exists(), stale());
    ensure!(
        x.login.is_empty() != x.team.is_empty() && (0..=5).contains(&x.role),
        bad("subject or role")
    );
    if !x.login.is_empty() {
        c.db.query_row(
            "SELECT 1 FROM principals WHERE name=? AND kind='user'",
            [&x.login],
            |_| Ok(()),
        )?;
    } else if x.role != 0 {
        c.db.query_row(
            "SELECT 1 FROM members WHERE org=? AND team=?",
            params![r.owner, x.team],
            |_| Ok(()),
        )?;
    }
    c.db.execute(
        "DELETE FROM grants WHERE repo=? AND login=? AND team=?",
        params![r.id, x.login, x.team],
    )?;
    if x.role > 0 {
        c.db.execute(
            "INSERT INTO grants VALUES(?,?,?,?)",
            params![r.id, x.login, x.team, x.role],
        )?;
    }
    c.event(&r.id, "access.changed", &encode(&x)?, 0)?;
    Ok(Empty {})
}
pub fn list_collaborators(c: &Ctx, x: Repo) -> R<Grants> {
    let repo = c.repo(&x.repo, 1)?.id;
    Ok(Grants {
        grants: list(
            c.db,
            "SELECT login,team,max(role) FROM (
                SELECT login,team,role FROM grants WHERE repo=?1
                UNION ALL SELECT m.login,'',s.role FROM site_project_members s
                  JOIN site_user_mappings m ON m.id=s.mapping WHERE s.repo=?1
            ) all_grants GROUP BY login,team",
            [&repo],
            |row| {
                Ok(Grant {
                    repo: repo.clone(),
                    login: row.get(0)?,
                    team: row.get(1)?,
                    role: row.get(2)?,
                })
            },
        )?,
    })
}
pub fn set_rules(c: &Ctx, mut x: Rules) -> R<Repository> {
    let mut r = c.repo(&x.repo, 5)?;
    c.writable(&r.id)?;
    ensure!(x.approvals >= 0 && x.approvals <= 100, bad("approvals"));
    for check in &mut x.checks {
        let (issuer, n) = check.split_once('/').ok_or_else(|| bad("issuer/name"))?;
        c.db.query_row(
            "SELECT 1 FROM tokens WHERE service AND id=? AND repo=? AND expires>?",
            params![issuer, r.id, now()],
            |_| Ok(()),
        )?;
        *check = format!("{issuer}/{}", name(n)?);
    }
    if x.approvals > 0 || !x.checks.is_empty() || x.resolve_threads {
        x.require_mr = true;
    }
    x.repo = r.id.clone();
    r.rules = Some(x);
    save(c, r, "rules.changed")
}
pub fn delete_repository(c: &Ctx, x: Repo) -> R<Empty> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(r.role == 5, denied());
    c.writable(&r.id)?;
    soft_delete(c, r)?;
    Ok(Empty {})
}

pub(super) fn soft_delete(c: &Ctx, mut r: Repository) -> R<Repository> {
    r.deleted = now();
    crate::keys::revoke_deploy_keys(c, &r.id)?;
    c.db.execute("DELETE FROM webhooks WHERE repo=?", [&r.id])?;
    save(c, r, "repository.deleted")
}
fn deleted(c: &Ctx, key: &str) -> R<Repository> {
    let mut r = c.lookup(key)?;
    c.access(&mut r)?;
    ensure!(r.role == 5 && r.deleted > 0, absent());
    Ok(r)
}
pub fn restore_repository(c: &Ctx, x: Repo) -> R<Repository> {
    restore(c, deleted(c, &x.repo)?)
}
pub(super) fn restore(c: &Ctx, mut r: Repository) -> R<Repository> {
    r.deleted = 0;
    save(c, r, "repository.restored")
}
pub fn purge_repository(c: &Ctx, x: Repo) -> R<Empty> {
    let r = deleted(c, &x.repo)?;
    ensure!(now() - r.deleted >= 86400 * 7, blocked("7 day retention"));
    c.writable(&r.id)?;
    crate::merge::reserve_review_ids(c.db)?;
    c.db.execute("DELETE FROM repos WHERE id=?", [&r.id])?;
    c.db.execute("DELETE FROM tokens WHERE repo=?", [&r.id])?;
    c.db.execute("DELETE FROM requests WHERE repo=?", [&r.id])?;
    c.event(&r.id, "repository.purged", "", 0)?;
    Ok(Empty {})
}
