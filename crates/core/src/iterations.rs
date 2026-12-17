// [INPUT]: 已授权项目、迭代名称和 Unix 秒时间范围
// [OUTPUT]: 可按时间排列、设置版本并分配给项目卡片的迭代
// [POS]: 复用项目权限，所有排期变更与审计事件在同一事务完成
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    projects::{open_board, project},
    store::*,
};

fn row(r: &Row) -> R<ProjectIteration> {
    Ok(ProjectIteration {
        project: r.get(0)?,
        id: r.get(1)?,
        name: r.get(2)?,
        start: r.get(3)?,
        end: r.get(4)?,
        version: r.get(5)?,
    })
}

fn validate(name: &str, start: i64, end: i64) -> R<()> {
    ensure!(
        !name.trim().is_empty() && name.len() <= 256 && !name.contains('\0'),
        bad("iteration name")
    );
    ensure!(start >= 0 && end > start, bad("iteration time range"));
    Ok(())
}

pub(crate) fn check_assignment(c: &Ctx, project: &str, id: i64) -> R<()> {
    ensure!(id >= 0, bad("iteration"));
    if id > 0 {
        c.db.query_row(
            "SELECT 1 FROM project_iterations WHERE project=? AND id=?",
            params![project, id],
            |_| Ok(()),
        )?;
    }
    Ok(())
}

pub(crate) fn list_project_iterations(c: &Ctx, x: ProjectKey) -> R<ProjectIterations> {
    let p = project(c, &x.project)?;
    let iterations = list(
        c.db,
        "SELECT project,id,name,starts,ends,version FROM project_iterations WHERE project=? ORDER BY starts,id",
        [&p.id],
        row,
    )?;
    Ok(ProjectIterations { iterations })
}

pub(crate) fn create_project_iteration(c: &Ctx, x: NewProjectIteration) -> R<ProjectIteration> {
    let p = open_board(c, &x.project)?;
    validate(&x.name, x.start, x.end)?;
    let count: i64 = c.db.query_row(
        "SELECT count(*) FROM project_iterations WHERE project=?",
        [&p.id],
        |r| r.get(0),
    )?;
    ensure!(count < 200, full());
    let id = c.event("", "project.iteration.created", &p.id, 0)?;
    c.db.execute(
        "INSERT INTO project_iterations(project,id,name,starts,ends) VALUES(?,?,?,?,?)",
        params![p.id, id, x.name, x.start, x.end],
    )?;
    Ok(ProjectIteration {
        project: p.id,
        id,
        name: x.name,
        start: x.start,
        end: x.end,
        version: 1,
    })
}

pub(crate) fn update_project_iteration(c: &Ctx, x: ProjectIterationPatch) -> R<ProjectIteration> {
    let p = open_board(c, &x.project)?;
    ensure!(
        x.name.is_some() || x.start.is_some() || x.end.is_some(),
        bad("empty iteration patch")
    );
    let mut current = c.db.query_row(
        "SELECT project,id,name,starts,ends,version FROM project_iterations WHERE project=? AND id=?",
        params![p.id,x.id],row,
    )?;
    ensure!(current.version == x.version, stale());
    if let Some(name) = x.name {
        current.name = name;
    }
    current.start = x.start.unwrap_or(current.start);
    current.end = x.end.unwrap_or(current.end);
    validate(&current.name, current.start, current.end)?;
    ensure!(c.db.execute(
        "UPDATE project_iterations SET name=?,starts=?,ends=?,version=version+1 WHERE project=? AND id=? AND version=?",
        params![current.name,current.start,current.end,p.id,x.id,x.version],
    )? == 1, stale());
    current.version += 1;
    c.event("", "project.iteration.updated", &p.id, 0)?;
    Ok(current)
}

pub(crate) fn delete_project_iteration(c: &Ctx, x: ProjectIterationKey) -> R<Empty> {
    let p = open_board(c, &x.project)?;
    let used: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_items WHERE project=? AND iteration_id=?)",
        params![p.id, x.id],
        |r| r.get(0),
    )?;
    ensure!(!used, blocked("iteration has items"));
    ensure!(
        c.db.execute(
            "DELETE FROM project_iterations WHERE project=? AND id=?",
            params![p.id, x.id]
        )? == 1,
        absent()
    );
    c.event("", "project.iteration.deleted", &p.id, 0)?;
    Ok(Empty {})
}
