// [INPUT]: 用户、组织、仓库表和 Git 裸仓库
// [OUTPUT]: 仓库授权、规则、转移与生命周期操作
// [POS]: 代码、协作、订阅与附件共享可见性判定
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, identity::owns, store::*};
impl Ctx<'_> {
    pub fn lookup(&self, key: &str) -> R<Repository> {
        let (body, cursor): (String, i64) = self.db.query_row(
            "SELECT body,rowid FROM repos WHERE id=?1 OR owner||'/'||name=?1",
            [key.to_ascii_lowercase()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut repo: Repository = decode(&body)?;
        repo.cursor = cursor;
        Ok(repo)
    }
    pub fn access(&self, r: &mut Repository) -> R<()> {
        r.role = 0;
        r.sources.clear();
        if !self.scope.is_empty() && self.scope != r.id {
            return Ok(());
        }
        if r.internal {
            r.role = 1;
            r.sources.push("internal".into());
        }
        if owns(self, &r.owner)? {
            r.role = 5;
            r.sources.push("owner".into());
        }
        for (team, role) in list(
            self.db,
            "SELECT team,role FROM grants g WHERE repo=?1 AND (login=?2 OR team<>'' AND team IN(SELECT team FROM members WHERE org=?3 AND login=?2))",
            params![r.id, self.user, r.owner],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )? {
            r.role = r.role.max(role);
            r.sources.push(if team.is_empty() {
                "direct".into()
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
    c.db.execute(
        "INSERT INTO paths VALUES(?,?)",
        params![format!("{}/{}", r.owner, r.name), r.id],
    )?;
    Ok(())
}
pub fn create_repository(c: &Ctx, x: NewRepo) -> R<Repository> {
    c.unrestricted()?;
    let owner = if x.owner.is_empty() {
        c.user.clone()
    } else {
        name(&x.owner)?
    };
    ensure!(owns(c, &owner)?, denied());
    let mut r = Repository {
        id: id(),
        owner,
        name: name(&x.name)?,
        description: x.description,
        internal: x.internal,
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
    c.db.execute(
        "INSERT INTO repos VALUES(?,?,?,?)",
        params![r.id, r.owner, r.name, "{}"],
    )?;
    r.cursor = c.db.last_insert_rowid();
    git::init(c, &r, x.readme)?;
    save(c, r, "repository.created")
}
pub fn get_repository(c: &Ctx, x: Repo) -> R<Repository> {
    c.repo(&x.repo, 1)
}
pub fn list_repositories(c: &Ctx, x: Page) -> R<Repositories> {
    let mut out = Repositories::default();
    let mut stmt = c.db.prepare(
        "SELECT rowid,body FROM repos WHERE rowid>? AND instr(owner||'/'||name,?)>0 ORDER BY rowid",
    )?;
    let mut rows = stmt.query(params![x.after, x.query.to_ascii_lowercase()])?;
    while let Some(row) = rows.next()? {
        let mut r: Repository = decode(&row.get::<_, String>(1)?)?;
        r.cursor = row.get(0)?;
        c.access(&mut r)?;
        if (x.deleted && r.deleted > 0 && r.role == 5)
            || (!x.deleted && r.deleted == 0 && r.role > 0)
        {
            out.repositories.push(r);
        }
        if out.repositories.len() >= limit(x.limit) as usize {
            break;
        }
    }
    Ok(out)
}
pub fn update_repository(c: &Ctx, x: RepoPatch) -> R<Repository> {
    let mut r = c.repo(&x.repo, 1)?;
    ensure!(r.role >= 4, denied());
    ensure!(r.version == x.version, stale());
    c.writable(&r.id)?;
    if r.archived {
        ensure!(x.archived == Some(false), blocked("archived"));
    }
    if x.archived.is_some() || x.internal.is_some() || x.name.is_some() || x.branch.is_some() {
        ensure!(r.role == 5, denied());
    }
    if let Some(v) = x.archived {
        r.archived = v;
    }
    if let Some(v) = x.internal {
        r.internal = v;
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
    }
    save(c, r, "repository.updated")
}
pub fn transfer_repository(c: &Ctx, x: Transfer) -> R<Repository> {
    c.unrestricted()?;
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
        r.owner = target;
        r.transfer_to.clear();
        reserve(c, &r)?;
        c.db.execute("DELETE FROM grants WHERE repo=?", [&r.id])?;
        c.db.execute("DELETE FROM tokens WHERE repo=?", [&r.id])?;
        r.internal = false;
    } else {
        c.db.query_row("SELECT 1 FROM principals WHERE name=?", [&target], |_| {
            Ok(())
        })?;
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
            "SELECT login,team,role FROM grants WHERE repo=?",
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
    let mut r = c.repo(&x.repo, 1)?;
    ensure!(r.role == 5, denied());
    c.writable(&r.id)?;
    r.deleted = now();
    save(c, r, "repository.deleted")?;
    Ok(Empty {})
}
fn deleted(c: &Ctx, key: &str) -> R<Repository> {
    let mut r = c.lookup(key)?;
    c.access(&mut r)?;
    ensure!(r.role == 5 && r.deleted > 0, absent());
    Ok(r)
}
pub fn restore_repository(c: &Ctx, x: Repo) -> R<Repository> {
    let mut r = deleted(c, &x.repo)?;
    r.deleted = 0;
    save(c, r, "repository.restored")
}
pub fn purge_repository(c: &Ctx, x: Repo) -> R<Empty> {
    let r = deleted(c, &x.repo)?;
    ensure!(now() - r.deleted >= 86400 * 7, blocked("7 day retention"));
    c.writable(&r.id)?;
    c.db.execute("DELETE FROM repos WHERE id=?", [&r.id])?;
    c.db.execute("DELETE FROM tokens WHERE repo=?", [&r.id])?;
    c.db.execute("DELETE FROM requests WHERE repo=?", [&r.id])?;
    c.event(&r.id, "repository.purged", "", 0)?;
    Ok(Empty {})
}
