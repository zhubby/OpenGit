// [INPUT]: 组织成员、团队父子关系、组织默认角色、仓库及上游的可见性与授权
// [OUTPUT]: 组织策略、启用的仓库可读账号和仓库、引用规则及 CODEOWNERS 共用的有效团队
// [POS]: 所有继承在授权时按当前成员关系计算，禁止跨组织和循环引用
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    identity::{organization_scope, owns},
    store::*,
};

fn owner(c: &Ctx, org: &str) -> R<()> {
    organization_scope(c, "policy:write")?;
    ensure!(org != c.user && owns(c, org)?, denied());
    Ok(())
}

pub(crate) fn set_org_default(c: &Ctx, mut x: OrgDefault) -> R<Empty> {
    x.org = name(&x.org)?;
    owner(c, &x.org)?;
    ensure!((0..=5).contains(&x.role), bad("role"));
    c.db.execute(
        "INSERT INTO org_defaults VALUES(?,?) ON CONFLICT(org) DO UPDATE SET role=excluded.role",
        params![x.org, x.role],
    )?;
    c.event("", "org.default_role", &encode(&x)?, 0)?;
    Ok(Empty {})
}

pub(crate) fn set_team_parent(c: &Ctx, mut x: TeamParent) -> R<Empty> {
    x.org = name(&x.org)?;
    owner(c, &x.org)?;
    x.parent = name(&x.parent)?;
    x.child = name(&x.child)?;
    if x.remove {
        c.db.execute(
            "DELETE FROM nested_teams WHERE org=? AND parent=? AND child=?",
            params![x.org, x.parent, x.child],
        )?;
    } else {
        ensure!(x.parent != x.child, bad("team cycle"));
        for team in [&x.parent, &x.child] {
            c.db.query_row(
                "SELECT 1 FROM members WHERE org=? AND team=? LIMIT 1",
                params![x.org, team],
                |_| Ok(()),
            )?;
        }
        let cycle:bool=c.db.query_row(
            "WITH RECURSIVE ancestors(team) AS (
                SELECT parent FROM nested_teams WHERE org=?1 AND child=?2
                UNION SELECT n.parent FROM ancestors a JOIN nested_teams n ON n.child=a.team WHERE n.org=?1
            ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE team=?3)",params![x.org,x.parent,x.child],|r|r.get(0))?;
        ensure!(!cycle, bad("team cycle"));
        c.db.execute(
            "INSERT INTO nested_teams VALUES(?,?,?) ON CONFLICT DO NOTHING",
            params![x.org, x.parent, x.child],
        )?;
    }
    c.event("", "org.team_parent", &encode(&x)?, 0)?;
    Ok(Empty {})
}

pub(crate) fn get_org_policy(c: &Ctx, x: Org) -> R<OrgPolicy> {
    organization_scope(c, "policy:read")?;
    let org = name(&x.name)?;
    c.db.query_row(
        "SELECT 1 FROM members WHERE org=? AND login=? AND team=''",
        params![org, c.user],
        |_| Ok(()),
    )?;
    let role =
        c.db.query_row("SELECT role FROM org_defaults WHERE org=?", [&org], |r| {
            r.get(0)
        })
        .optional()?
        .unwrap_or(0);
    let parents = list(
        c.db,
        "SELECT parent,child FROM nested_teams WHERE org=? ORDER BY parent,child",
        [&org],
        |row| {
            Ok(TeamParent {
                org: org.clone(),
                parent: row.get(0)?,
                child: row.get(1)?,
                remove: false,
            })
        },
    )?;
    Ok(OrgPolicy { org, role, parents })
}

// UNION 去重，避免多条继承链重复授予同一角色。
const EFFECTIVE: &str = "WITH RECURSIVE effective(team) AS (
    SELECT team FROM members WHERE org=?1 AND login=?2 AND team<>''
    UNION SELECT n.parent FROM effective e JOIN nested_teams n ON n.child=e.team WHERE n.org=?1
)";

pub(crate) fn includes(c: &Ctx, org: &str, user: &str, team: &str) -> R<bool> {
    let sql = format!("{EFFECTIVE} SELECT EXISTS(SELECT 1 FROM effective WHERE team=?3)");
    c.db.query_row(&sql, params![org, user, team], |r| r.get(0))
}

pub(crate) fn grants(c: &Ctx, r: &Repository) -> R<Vec<(String, i64)>> {
    let sql=format!("{EFFECTIVE}
        SELECT team,role FROM grants WHERE repo=?3 AND (login=?2 OR team IN (SELECT team FROM effective))
        UNION ALL SELECT 'org/default', d.role FROM org_defaults d JOIN members m ON m.org=d.org
        WHERE d.org=?1 AND d.role>0 AND m.login=?2 AND m.team=''");
    list(c.db, &sql, params![r.owner, c.user, r.id], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })
}

// 按 Ctx::access 的规则反查读者。一次查询展开授权团队的子团队，
// 只保留在派生链上每个私有仓库都可读的账号，避免逐个账号查询权限。
pub(crate) fn readers(
    c: &Ctx,
    repo: &Repository,
    query: &str,
    after: &str,
    limit: i64,
) -> R<Vec<String>> {
    let private = c.db.dialect(
        "NOT coalesce(json_extract(r.body,'$.public'),0)",
        "NOT coalesce((r.body::jsonb->>'public')::boolean,false)",
    );
    let matches = c.db.dialect("instr(p.name,?3)>0", "strpos(p.name,?3)>0");
    let sql = format!(
        "WITH RECURSIVE lineage(repo) AS (
            SELECT id FROM repos WHERE id=?1
            UNION SELECT f.upstream FROM lineage l JOIN forks f ON f.repo=l.repo
        ), restricted(repo,owner) AS (
            SELECT r.id,r.owner FROM lineage l JOIN repos r ON r.id=l.repo WHERE {private}
        ), teams(repo,org,team) AS (
            SELECT g.repo,r.owner,g.team FROM restricted r JOIN grants g ON g.repo=r.repo WHERE g.team<>''
            UNION SELECT t.repo,t.org,n.child FROM teams t JOIN nested_teams n
                ON n.org=t.org AND n.parent=t.team
        ), readers(repo,login) AS (
            SELECT repo,owner FROM restricted
            UNION ALL SELECT r.repo,m.login FROM restricted r JOIN members m ON m.org=r.owner AND m.team=''
                LEFT JOIN org_defaults d ON d.org=m.org WHERE m.role='owner' OR d.role>0
            UNION ALL SELECT g.repo,g.login FROM restricted r JOIN grants g ON g.repo=r.repo WHERE g.login<>''
            UNION ALL SELECT t.repo,m.login FROM teams t JOIN members m ON m.org=t.org AND m.team=t.team
        )
        SELECT p.name FROM principals p
        WHERE p.kind='user' AND NOT p.disabled AND p.name>?2 AND {matches}
          AND (NOT EXISTS(SELECT 1 FROM restricted) OR p.name IN (
              SELECT login FROM readers GROUP BY login HAVING count(DISTINCT repo)=(SELECT count(*) FROM restricted)
          ))
        ORDER BY p.name LIMIT ?4"
    );
    list(c.db, &sql, params![repo.id, after, query, limit], |row| {
        row.get(0)
    })
}
