// [INPUT]: 两端仓库权限、Issue 编号、父子关系与依赖图
// [OUTPUT]: 新建、删除和双向列出当前可见的 Issue 关联
// [POS]: 在同一写事务内检查父项唯一性、环路和两端权限，供单仓恢复复核外部关联
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{issues, store::*};
use std::collections::HashMap;

fn require_issue(c: &Ctx, repo: &str, number: i64) -> R<()> {
    ensure!(
        issues::load(c, repo, number)?.kind == "issue",
        bad("issue required")
    );
    Ok(())
}

pub(crate) fn validate_graph(db: &Connection, edge: &IssueRelation) -> R<()> {
    if edge.relation == "related" {
        return Ok(());
    }
    if edge.relation == "subtask" {
        let parent: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM issue_links WHERE target=? AND other=?
                AND relation='subtask' AND (repo<>? OR number<>?))",
            params![edge.target, edge.other, edge.repo, edge.number],
            |r| r.get(0),
        )?;
        ensure!(!parent, blocked("subtask already has a parent"));
    }
    // 父项指向子项，依赖方指向前置项。两类边混合也不能形成环。
    let cycle: bool = db.query_row(
        "WITH RECURSIVE reachable(repo,number) AS (
            SELECT ?1,?2
            UNION
            SELECT l.target,l.other FROM issue_links l
            JOIN reachable r ON l.repo=r.repo AND l.number=r.number
            WHERE l.relation IN ('subtask','depends-on')
        ) SELECT EXISTS(SELECT 1 FROM reachable WHERE repo=?3 AND number=?4)",
        params![edge.target, edge.other, edge.repo, edge.number],
        |r| r.get(0),
    )?;
    ensure!(!cycle, blocked("cyclic issue relation"));
    Ok(())
}

pub(crate) fn set_relation(c: &Ctx, mut x: IssueRelation) -> R<Empty> {
    ensure!(
        matches!(x.relation.as_str(), "subtask" | "depends-on" | "related"),
        bad("unknown relation")
    );
    x.repo = c.repo(&x.repo, 2)?.id;
    x.target = if x.target.is_empty() {
        x.repo.clone()
    } else {
        c.repo(&x.target, 2)?.id
    };
    ensure!(x.repo != x.target || x.number != x.other, bad("self link"));
    require_issue(c, &x.repo, x.number)?;
    require_issue(c, &x.target, x.other)?;
    if x.relation == "related" && (&x.repo, x.number) > (&x.target, x.other) {
        std::mem::swap(&mut x.repo, &mut x.target);
        std::mem::swap(&mut x.number, &mut x.other);
    }
    let sql = if x.remove {
        "DELETE FROM issue_links WHERE repo=? AND number=? AND relation=? AND target=? AND other=?"
    } else {
        validate_graph(c.db, &x)?;
        "INSERT INTO issue_links(repo,number,relation,target,other) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING"
    };
    if c.db.execute(
        sql,
        params![x.repo, x.number, x.relation, x.target, x.other],
    )? > 0
    {
        let action = if x.remove {
            "issue.unlinked"
        } else {
            "issue.linked"
        };
        // 两端订阅者权限可能不同，事件不保存对端的仓库、编号或标题。
        c.event(&x.repo, action, &x.relation, x.number)?;
        c.event(&x.target, action, &x.relation, x.other)?;
    }
    Ok(Empty {})
}

pub(crate) fn list_relations(c: &Ctx, x: ItemKey) -> R<IssueRelations> {
    let repo = c.repo(&x.repo, 1)?;
    require_issue(c, &repo.id, x.number)?;
    let links = list(
        c.db,
        "SELECT repo,number,relation,target,other FROM issue_links
            WHERE (repo=?1 AND number=?2) OR (target=?1 AND other=?2)
            ORDER BY relation,repo,number,target,other",
        params![repo.id, x.number],
        |r| {
            Ok(IssueRelation {
                repo: r.get(0)?,
                number: r.get(1)?,
                relation: r.get(2)?,
                target: r.get(3)?,
                other: r.get(4)?,
                remove: false,
            })
        },
    )?;
    let mut visible = HashMap::from([(repo.id.as_str(), true)]);
    let mut relations = Vec::new();
    for link in &links {
        let peer = if link.repo == repo.id {
            &link.target
        } else {
            &link.repo
        };
        let allowed = match visible.entry(peer) {
            std::collections::hash_map::Entry::Occupied(v) => *v.get(),
            std::collections::hash_map::Entry::Vacant(v) => {
                let mut r = c.lookup(peer)?;
                c.access(&mut r)?;
                *v.insert(r.deleted == 0 && r.role > 0)
            }
        };
        if allowed {
            relations.push(link.clone());
        }
    }
    Ok(IssueRelations { relations })
}
