// [INPUT]: 个人或组织项目、管理员核对的项目 ID 与版本、看板列、迭代和跨仓 Issue/MR 请求
// [OUTPUT]: 项目资料管理、按位置和体积分页的可见卡片和审计事件
// [POS]: 实例管理员可管理全站项目资料，看板访问继续复核项目权限和工作项所在仓库的实时可见性
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{identity::owns, issues, iterations, store::*};
use prost::Message;
use std::collections::HashMap;

fn project_row(r: &Row) -> R<Project> {
    Ok(Project {
        id: r.get(0)?,
        owner: r.get(1)?,
        name: r.get(2)?,
        description: r.get(3)?,
        closed: r.get(4)?,
        version: r.get(5)?,
        created: r.get(6)?,
        updated: r.get(7)?,
        cursor: r.get(8)?,
    })
}

pub(crate) fn project(c: &Ctx, key: &str) -> R<Project> {
    c.unrestricted()?;
    c.db.query_row(
        "SELECT id,owner,name,description,closed,version,created,updated,seq FROM projects
         WHERE (id=?1 OR owner||'/'||name=?1)
           AND (owner=?2 OR owner IN (SELECT org FROM members WHERE login=?2 AND team=''))",
        params![key.to_ascii_lowercase(), c.user],
        project_row,
    )
}

fn owned(c: &Ctx, key: &str) -> R<Project> {
    let p = project(c, key)?;
    ensure!(owns(c, &p.owner)?, denied());
    Ok(p)
}

pub(crate) fn open_board(c: &Ctx, key: &str) -> R<Project> {
    let p = owned(c, key)?;
    ensure!(!p.closed, blocked("project closed"));
    Ok(p)
}

fn check_text(s: &str) -> R<()> {
    ensure!(
        s.len() <= 8192 && !s.contains('\0'),
        bad("invalid project text")
    );
    Ok(())
}

pub(crate) fn create_project(c: &Ctx, x: NewProject) -> R<Project> {
    c.unrestricted()?;
    let owner = if x.owner.is_empty() {
        c.user.clone()
    } else {
        name(&x.owner)?
    };
    ensure!(owns(c, &owner)?, denied());
    insert_project(c, x, owner)
}

pub(crate) fn admin_create_project(c: &Ctx, x: NewProject) -> R<Project> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    let owner = name(&x.owner)?;
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind IN ('user','org') AND NOT disabled",
        [&owner],
        |_| Ok(()),
    )?;
    insert_project(c, x, owner)
}

fn insert_project(c: &Ctx, x: NewProject, owner: String) -> R<Project> {
    check_text(&x.description)?;
    let project = id();
    let cursor = c.event("", "project.created", &project, 0)?;
    let created = now();
    let p = Project {
        id: project,
        owner,
        name: name(&x.name)?,
        description: x.description,
        created,
        updated: created,
        cursor,
        version: 1,
        closed: false,
    };
    c.db.execute(
        "INSERT INTO projects(id,seq,owner,name,description,created,updated) VALUES(?,?,?,?,?,?,?)",
        params![
            p.id,
            p.cursor,
            p.owner,
            p.name,
            p.description,
            p.created,
            p.updated
        ],
    )?;
    for (column, position) in [("Todo", 1_i64), ("In Progress", 2), ("Done", 3)] {
        c.db.execute(
            "INSERT INTO project_columns(project,id,name,position) VALUES(?1,?2,?3,?2)",
            params![p.id, position, column],
        )?;
    }
    Ok(p)
}

pub(crate) fn get_project(c: &Ctx, x: ProjectKey) -> R<Project> {
    project(c, &x.project)
}

pub(crate) fn list_projects(c: &Ctx, x: ProjectQuery) -> R<Projects> {
    c.unrestricted()?;
    ensure!(x.after >= 0, bad("project cursor"));
    let owner = if x.owner.is_empty() {
        String::new()
    } else {
        name(&x.owner)?
    };
    let projects = list(
        c.db,
        "SELECT id,owner,name,description,closed,version,created,updated,seq FROM projects
         WHERE seq>?1 AND (?2='' OR owner=?2) AND closed=?3
           AND (owner=?4 OR owner IN (SELECT org FROM members WHERE login=?4 AND team=''))
         ORDER BY seq LIMIT ?5",
        params![x.after, owner, x.closed, c.user, limit(x.limit)],
        project_row,
    )?;
    Ok(Projects { projects })
}

pub(crate) fn admin_list_projects(c: &Ctx, x: AdminProjectQuery) -> R<AdminProjects> {
    ensure!(c.admin, denied());
    ensure!(x.after >= 0, bad("project cursor"));
    ensure!(
        x.query.len() <= 200 && !x.query.contains('\0'),
        bad("project query")
    );
    let owner = if x.owner.is_empty() {
        String::new()
    } else {
        name(&x.owner)?
    };
    let query = x.query.to_ascii_lowercase();
    let rows: Vec<Project> = list(
        c.db,
        c.db.dialect(
            "SELECT id,owner,name,description,closed,version,created,updated,seq FROM projects WHERE seq>?1 AND (?2='' OR owner=?2) AND (?3='' OR instr(lower(owner||'/'||name||' '||description),?3)>0) AND (?4 OR closed=0) ORDER BY seq LIMIT ?5",
            "SELECT id,owner,name,description,closed,version,created,updated,seq FROM projects WHERE seq>$1 AND ($2='' OR owner=$2) AND ($3='' OR strpos(lower(owner||'/'||name||' '||description),$3)>0) AND ($4 OR closed=false) ORDER BY seq LIMIT $5",
        ),
        params![x.after, owner, query, x.include_closed, limit(x.limit) + 1],
        project_row,
    )?;
    let page_size = limit(x.limit) as usize;
    let has_more = rows.len() > page_size;
    let mut projects = rows;
    projects.truncate(page_size);
    let next_after = if has_more {
        projects.last().map(|p| p.cursor).unwrap_or(x.after)
    } else {
        0
    };
    Ok(AdminProjects {
        projects,
        next_after,
    })
}

// 这里只解析管理员确认过的稳定 ID，不能用相同名称选中重建后的项目。
fn admin_project(c: &Ctx, id: &str, version: i64) -> R<Project> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    ensure!(
        version > 0 && id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        bad("project id and version")
    );
    let p = c.db.query_row(
        "SELECT id,owner,name,description,closed,version,created,updated,seq FROM projects WHERE id=?",
        [&id],
        project_row,
    )?;
    ensure!(p.version == version, stale());
    Ok(p)
}

pub(crate) fn admin_update_project(c: &Ctx, x: ProjectPatch) -> R<Project> {
    let p = admin_project(c, &x.project, x.version)?;
    apply_patch(c, p, x)
}

pub(crate) fn update_project(c: &Ctx, x: ProjectPatch) -> R<Project> {
    let p = owned(c, &x.project)?;
    ensure!(p.version == x.version, stale());
    apply_patch(c, p, x)
}

fn apply_patch(c: &Ctx, mut p: Project, x: ProjectPatch) -> R<Project> {
    ensure!(
        x.name.is_some() || x.description.is_some() || x.closed.is_some(),
        bad("empty project patch")
    );
    if let Some(v) = x.name {
        p.name = name(&v)?;
    }
    if let Some(v) = x.description {
        check_text(&v)?;
        p.description = v;
    }
    if let Some(v) = x.closed {
        p.closed = v;
    }
    p.version += 1;
    p.updated = now();
    ensure!(
        c.db.execute(
            "UPDATE projects SET name=?,description=?,closed=?,version=?,updated=? WHERE id=? AND version=?",
            params![p.name,p.description,p.closed,p.version,p.updated,p.id,x.version],
        )? == 1,
        stale()
    );
    c.event("", "project.updated", &p.id, 0)?;
    Ok(p)
}

pub(crate) fn delete_project(c: &Ctx, x: ProjectKey) -> R<Empty> {
    let p = owned(c, &x.project)?;
    remove_project(c, p)
}

pub(crate) fn admin_delete_project(c: &Ctx, x: AdminProjectDelete) -> R<Empty> {
    let p = admin_project(c, &x.project, x.version)?;
    ensure!(
        x.confirm_name == format!("{}/{}", p.owner, p.name),
        bad("project confirmation")
    );
    remove_project(c, p)
}

fn remove_project(c: &Ctx, p: Project) -> R<Empty> {
    ensure!(
        c.db.execute(
            "DELETE FROM projects WHERE id=? AND version=?",
            params![p.id, p.version]
        )? == 1,
        stale()
    );
    c.event("", "project.deleted", &p.id, 0)?;
    Ok(Empty {})
}

fn column_row(r: &Row) -> R<ProjectColumn> {
    Ok(ProjectColumn {
        project: r.get(0)?,
        id: r.get(1)?,
        name: r.get(2)?,
        position: r.get(3)?,
    })
}

fn column(c: &Ctx, project: &str, id: i64) -> R<ProjectColumn> {
    c.db.query_row(
        "SELECT project,id,name,position FROM project_columns WHERE project=? AND id=?",
        params![project, id],
        column_row,
    )
}

fn check_column(name: &str) -> R<()> {
    ensure!(
        !name.trim().is_empty() && name.len() <= 256 && !name.contains('\0'),
        bad("column name")
    );
    Ok(())
}

pub(crate) fn list_project_columns(c: &Ctx, x: ProjectKey) -> R<ProjectColumns> {
    let p = project(c, &x.project)?;
    Ok(ProjectColumns {
        columns: list(
            c.db,
            "SELECT project,id,name,position FROM project_columns WHERE project=? ORDER BY position,id",
            [&p.id],
            column_row,
        )?,
    })
}

pub(crate) fn create_project_column(c: &Ctx, x: NewProjectColumn) -> R<ProjectColumn> {
    let p = open_board(c, &x.project)?;
    check_column(&x.name)?;
    let (count, last): (i64, i64) = c.db.query_row(
        "SELECT count(*),coalesce(max(position),0) FROM project_columns WHERE project=?",
        [&p.id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    ensure!(count < 200, full());
    let position = last.saturating_add(1);
    // 1–3 为默认列保留，自定义列删除后也不复用 ID。
    let id = c
        .event("", "project.column.created", &p.id, 0)?
        .checked_add(3)
        .ok_or_else(full)?;
    c.db.execute(
        "INSERT INTO project_columns(project,id,name,position) VALUES(?,?,?,?)",
        params![p.id, id, x.name, position],
    )?;
    Ok(ProjectColumn {
        project: p.id,
        id,
        name: x.name,
        position,
    })
}

pub(crate) fn update_project_column(c: &Ctx, x: ProjectColumnPatch) -> R<ProjectColumn> {
    let p = open_board(c, &x.project)?;
    let mut col = column(c, &p.id, x.id)?;
    ensure!(
        x.name.is_some() || x.position.is_some(),
        bad("empty column patch")
    );
    if let Some(v) = x.name {
        check_column(&v)?;
        col.name = v;
    }
    if let Some(v) = x.position {
        ensure!(v >= 0, bad("column position"));
        col.position = v;
    }
    c.db.execute(
        "UPDATE project_columns SET name=?,position=? WHERE project=? AND id=?",
        params![col.name, col.position, col.project, col.id],
    )?;
    c.event("", "project.column.updated", &p.id, 0)?;
    Ok(col)
}

pub(crate) fn delete_project_column(c: &Ctx, x: ProjectColumnKey) -> R<Empty> {
    let p = open_board(c, &x.project)?;
    let used: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_items WHERE project=? AND column_id=?)",
        params![p.id, x.id],
        |r| r.get(0),
    )?;
    ensure!(!used, blocked("column has items"));
    ensure!(
        c.db.execute(
            "DELETE FROM project_columns WHERE project=? AND id=?",
            params![p.id, x.id],
        )? == 1,
        absent()
    );
    c.event("", "project.column.deleted", &p.id, 0)?;
    Ok(Empty {})
}

fn card_row(r: &Row) -> R<ProjectItem> {
    Ok(ProjectItem {
        project: r.get(0)?,
        id: r.get(1)?,
        repo: r.get(2)?,
        number: r.get(3)?,
        column: r.get(4)?,
        position: r.get(5)?,
        note: r.get(6)?,
        item: None,
        iteration: r.get(7)?,
    })
}

fn card(c: &Ctx, project: &str, id: i64) -> R<ProjectItem> {
    let row = c.db.query_row(
        "SELECT project,id,repo,number,column_id,position,note,coalesce(iteration_id,0) FROM project_items WHERE project=? AND id=?",
        params![project,id],
        card_row,
    )?;
    c.repo(&row.repo, 1)?;
    Ok(row)
}

// 为 gRPC 消息封装保留余量。超大工作项仍可按仓库和编号单独读取。
const PAGE_BYTES: usize = 3 * 1024 * 1024;

fn bounded_card(mut row: ProjectItem) -> ProjectItem {
    if row.encoded_len() > PAGE_BYTES {
        row.item = None;
    }
    row
}

pub(crate) fn list_project_items(c: &Ctx, x: ProjectItemsQuery) -> R<ProjectItems> {
    let p = project(c, &x.project)?;
    ensure!(x.column >= 0 && x.after >= 0, bad("invalid project filter"));
    let iteration = match x.iteration {
        Some(id) => {
            iterations::check_assignment(c, &p.id, id)?;
            id
        }
        None => -1,
    };
    let (mut position, mut after) = if x.after == 0 {
        (-1, 0)
    } else {
        let row = card(c, &p.id, x.after)?;
        ensure!(x.column == 0 || x.column == row.column, absent());
        ensure!(iteration == -1 || iteration == row.iteration, absent());
        (row.position, row.id)
    };
    let mut visible = HashMap::new();
    let mut result = ProjectItems::default();
    let mut bytes = 0;
    let max = usize::try_from(limit(x.limit))?;
    // 过滤发生在应用分页限制之前，避免无权卡片挤掉后续可见卡片。
    loop {
        let rows = list(
            c.db,
            "SELECT project,id,repo,number,column_id,position,note,coalesce(iteration_id,0) FROM project_items
             WHERE project=?1 AND (?2=0 OR column_id=?2)
               AND (?5=-1 OR coalesce(iteration_id,0)=?5)
               AND (position,id)>(?3,?4) ORDER BY position,id LIMIT 64",
            params![p.id, x.column, position, after, iteration],
            card_row,
        )?;
        let end = rows.len() < 64;
        for mut row in rows {
            position = row.position;
            after = row.id;
            if !visible.contains_key(&row.repo) {
                let mut r = c.lookup(&row.repo)?;
                c.access(&mut r)?;
                visible.insert(row.repo.clone(), r.deleted == 0 && r.role > 0);
            }
            if visible[&row.repo] {
                row.item = Some(issues::load(c, &row.repo, row.number)?);
                let row = bounded_card(row);
                bytes += row.encoded_len();
                if bytes > PAGE_BYTES {
                    return Ok(result);
                }
                result.items.push(row);
                if result.items.len() == max {
                    return Ok(result);
                }
            }
        }
        if end {
            return Ok(result);
        }
    }
}

pub(crate) fn add_project_item(c: &Ctx, x: ProjectItemInput) -> R<ProjectItem> {
    let p = open_board(c, &x.project)?;
    check_text(&x.note)?;
    column(c, &p.id, x.column)?;
    iterations::check_assignment(c, &p.id, x.iteration)?;
    let r = c.repo(&x.repo, 1)?;
    let item = issues::load(c, &r.id, x.number)?;
    // 以全局事件序号给卡片排序，避免本列内的连续序号暴露隐藏卡片数。
    let id = c.event("", "project.item.added", &p.id, 0)?;
    let position = id;
    c.db.execute(
        "INSERT INTO project_items(project,id,repo,number,column_id,position,note,iteration_id) VALUES(?,?,?,?,?,?,?,NULLIF(?,0))",
        params![p.id, id, r.id, x.number, x.column, position, x.note, x.iteration],
    )?;
    Ok(bounded_card(ProjectItem {
        project: p.id,
        id,
        repo: r.id,
        number: x.number,
        column: x.column,
        iteration: x.iteration,
        position,
        note: x.note,
        item: Some(item),
    }))
}

pub(crate) fn update_project_item(c: &Ctx, x: ProjectItemPatch) -> R<ProjectItem> {
    let p = open_board(c, &x.project)?;
    let mut row = card(c, &p.id, x.id)?;
    ensure!(
        x.column.is_some() || x.note.is_some() || x.position.is_some() || x.iteration.is_some(),
        bad("empty card patch")
    );
    if let Some(target) = x.column {
        column(c, &p.id, target)?;
        row.column = target;
    }
    if let Some(id) = x.iteration {
        iterations::check_assignment(c, &p.id, id)?;
        row.iteration = id;
    }
    if let Some(note) = x.note {
        check_text(&note)?;
        row.note = note;
    }
    if let Some(position) = x.position {
        ensure!(position >= 0, bad("item position"));
        row.position = position;
    }
    row.item = Some(issues::load(c, &row.repo, row.number)?);
    c.db.execute(
        "UPDATE project_items SET column_id=?,position=?,note=?,iteration_id=NULLIF(?,0) WHERE project=? AND id=?",
        params![row.column, row.position, row.note, row.iteration, row.project, row.id],
    )?;
    c.event("", "project.item.updated", &p.id, 0)?;
    Ok(bounded_card(row))
}

pub(crate) fn delete_project_item(c: &Ctx, x: ProjectItemKey) -> R<Empty> {
    let p = open_board(c, &x.project)?;
    card(c, &p.id, x.id)?;
    c.db.execute(
        "DELETE FROM project_items WHERE project=? AND id=?",
        params![p.id, x.id],
    )?;
    c.event("", "project.item.removed", &p.id, 0)?;
    Ok(Empty {})
}
