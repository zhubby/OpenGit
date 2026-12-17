// [INPUT]: Projects、看板列、迭代和 Issue/MR 卡片命令
// [OUTPUT]: 项目管理结果，支持文本和 JSON 输出
// [POS]: 通过 OpenGit gRPC 客户端调用跨仓项目接口
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[derive(Subcommand)]
pub(super) enum Action {
    /// 创建项目并初始化 Todo、In Progress、Done 三列
    Create {
        name: String,
        #[arg(long, default_value = "")]
        owner: String,
        #[arg(short, long, default_value = "")]
        description: String,
    },
    /// 列出当前身份可见的项目
    List {
        #[arg(long, default_value = "")]
        owner: String,
        #[arg(long)]
        closed: bool,
        #[arg(long, short = 'L', default_value_t = 30, value_parser = clap::value_parser!(i64).range(1..=200))]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        after: i64,
    },
    /// 查看项目详情
    View { project: String },
    /// 修改项目名称或描述
    Edit {
        project: String,
        #[arg(long)]
        name: Option<String>,
        #[arg(short, long)]
        description: Option<String>,
    },
    /// 关闭项目，暂停看板写入
    Close { project: String },
    /// 重新开放项目
    Reopen { project: String },
    /// 删除项目、列和卡片，保留仓库中的工作项
    Delete {
        project: String,
        #[arg(long)]
        yes: bool,
    },
    /// 管理项目看板列
    #[command(subcommand)]
    Column(ColumnAction),
    /// 按起止时间安排项目迭代
    #[command(subcommand)]
    Iteration(IterationAction),
    /// 管理项目中的 Issue/MR 卡片
    #[command(subcommand)]
    Item(ItemAction),
}

#[derive(Subcommand)]
pub(super) enum ColumnAction {
    /// 列出项目列
    List { project: String },
    /// 创建项目列
    Create { project: String, name: String },
    /// 修改项目列
    Edit {
        project: String,
        id: i64,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        position: Option<i64>,
    },
    /// 删除空项目列
    Delete {
        project: String,
        id: i64,
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum IterationAction {
    /// 查看项目迭代及版本号
    List { project: String },
    /// 创建迭代，时间参数为 Unix 秒，结束时间不含在内
    Create {
        project: String,
        name: String,
        #[arg(long)]
        start: i64,
        #[arg(long)]
        end: i64,
    },
    /// 按上次读取的版本号修改迭代
    Edit {
        project: String,
        id: i64,
        #[arg(long)]
        version: i64,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        start: Option<i64>,
        #[arg(long)]
        end: Option<i64>,
    },
    /// 删除没有卡片的迭代
    Delete {
        project: String,
        id: i64,
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum ItemAction {
    /// 列出项目卡片
    List {
        project: String,
        #[arg(long, default_value_t = 0)]
        column: i64,
        /// 按迭代 ID 筛选，0 表示尚未安排迭代
        #[arg(long)]
        iteration: Option<i64>,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long, short = 'L', default_value_t = 50, value_parser = clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 将 Issue 或 MR 加入项目列
    Add {
        project: String,
        #[arg(value_name = "OWNER/REPO")]
        repository: String,
        number: i64,
        #[arg(long)]
        column: i64,
        #[arg(long, default_value_t = 0)]
        iteration: i64,
        #[arg(long, default_value = "")]
        note: String,
    },
    /// 修改卡片列、排序或备注
    Edit {
        project: String,
        id: i64,
        #[arg(long)]
        column: Option<i64>,
        /// 传入迭代 ID，或以 0 取消安排
        #[arg(long)]
        iteration: Option<i64>,
        #[arg(long)]
        position: Option<i64>,
        #[arg(long)]
        note: Option<String>,
    },
    /// 移除项目卡片
    Delete {
        project: String,
        id: i64,
        #[arg(long)]
        yes: bool,
    },
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    match action {
        Action::Create {
            owner,
            name,
            description,
        } => {
            let project = rpc!(
                cx,
                create_project,
                NewProject {
                    owner,
                    name,
                    description,
                }
            );
            cx.show(
                &project,
                format!(
                    "{}/{} · {}",
                    project.owner, project.name, project.description
                ),
            )
        }
        Action::List {
            owner,
            closed,
            limit,
            after,
        } => {
            let projects = rpc!(
                cx,
                list_projects,
                ProjectQuery {
                    owner,
                    closed,
                    limit,
                    after,
                }
            );
            cx.list(
                &projects.projects,
                "项目\t所有者\t状态\t描述",
                |p| {
                    format!(
                        "{}\t{}\t{}\t{}",
                        p.name,
                        p.owner,
                        if p.closed { "closed" } else { "open" },
                        p.description
                    )
                },
            )
        }
        Action::Delete { project, yes } => {
            ensure!(yes, "删除项目需要 --yes");
            rpc!(
                cx,
                delete_project,
                ProjectKey {
                    project: project.clone()
                }
            );
            cx.show(&json!({"deleted":project}), format!("已删除项目 {project}"))
        }
        Action::View { project } => {
            let value = rpc!(cx, get_project, ProjectKey { project });
            show_project(cx, &value)
        }
        Action::Edit {
            project,
            name,
            description,
        } => {
            ensure!(
                name.is_some() || description.is_some(),
                "请提供要修改的字段"
            );
            update(
                cx,
                project,
                ProjectPatch {
                    name,
                    description,
                    ..Default::default()
                },
            )
            .await
        }
        Action::Close { project } => {
            update(
                cx,
                project,
                ProjectPatch {
                    closed: Some(true),
                    ..Default::default()
                },
            )
            .await
        }
        Action::Reopen { project } => {
            update(
                cx,
                project,
                ProjectPatch {
                    closed: Some(false),
                    ..Default::default()
                },
            )
            .await
        }
        Action::Column(action) => column(cx, action).await,
        Action::Iteration(action) => iteration(cx, action).await,
        Action::Item(action) => item(cx, action).await,
    }
}

async fn update(cx: &mut Client, project: String, mut patch: ProjectPatch) -> Result<()> {
    let current = rpc!(cx, get_project, ProjectKey { project });
    patch.project = current.id;
    patch.version = current.version;
    let value = rpc!(cx, update_project, patch);
    show_project(cx, &value)
}

fn show_project(cx: &Client, value: &Project) -> Result<()> {
    cx.show(
        value,
        format!(
            "{}/{} · {}\n{}",
            value.owner,
            value.name,
            if value.closed { "closed" } else { "open" },
            value.description
        ),
    )
}

async fn column(cx: &mut Client, action: ColumnAction) -> Result<()> {
    let value = match action {
        ColumnAction::List { project } => {
            let rows = rpc!(cx, list_project_columns, ProjectKey { project });
            return cx.list(&rows.columns, "ID\t名称\t位置", |c| {
                format!("{}\t{}\t{}", c.id, c.name, c.position)
            });
        }
        ColumnAction::Create { project, name } => {
            rpc!(
                cx,
                create_project_column,
                NewProjectColumn { project, name }
            )
        }
        ColumnAction::Edit {
            project,
            id,
            name,
            position,
        } => {
            ensure!(name.is_some() || position.is_some(), "请提供要修改的字段");
            rpc!(
                cx,
                update_project_column,
                ProjectColumnPatch {
                    project,
                    id,
                    name,
                    position,
                }
            )
        }
        ColumnAction::Delete { project, id, yes } => {
            ensure!(yes, "删除项目列需要 --yes");
            rpc!(cx, delete_project_column, ProjectColumnKey { project, id });
            return cx.show(&json!({"deleted": id}), format!("已删除列 {id}"));
        }
    };
    cx.show(
        &value,
        format!("{} · {} · {}", value.id, value.name, value.position),
    )
}

async fn iteration(cx: &mut Client, action: IterationAction) -> Result<()> {
    let describe = |v: &ProjectIteration| {
        format!(
            "{}\t{}\t{}\t{}\t{}",
            v.id, v.name, v.start, v.end, v.version
        )
    };
    let result = match action {
        IterationAction::List { project } => {
            let rows = rpc!(cx, list_project_iterations, ProjectKey { project });
            return cx.list(&rows.iterations, "ID\t迭代\t开始\t结束\t版本", describe);
        }
        IterationAction::Create {
            project,
            name,
            start,
            end,
        } => {
            rpc!(
                cx,
                create_project_iteration,
                NewProjectIteration {
                    project,
                    name,
                    start,
                    end
                }
            )
        }
        IterationAction::Edit {
            project,
            id,
            name,
            start,
            end,
            version,
        } => {
            ensure!(
                name.is_some() || start.is_some() || end.is_some(),
                "请提供要修改的字段"
            );
            rpc!(
                cx,
                update_project_iteration,
                ProjectIterationPatch {
                    project,
                    id,
                    name,
                    start,
                    end,
                    version
                }
            )
        }
        IterationAction::Delete { project, id, yes } => {
            ensure!(yes, "删除迭代需要 --yes");
            rpc!(
                cx,
                delete_project_iteration,
                ProjectIterationKey { project, id }
            );
            return cx.show(&json!({"deleted":id}), format!("已删除迭代 {id}"));
        }
    };
    cx.show(&result, describe(&result))
}

async fn item(cx: &mut Client, action: ItemAction) -> Result<()> {
    let value = match action {
        ItemAction::List {
            project,
            column,
            iteration,
            after,
            limit,
        } => {
            let rows = rpc!(
                cx,
                list_project_items,
                ProjectItemsQuery {
                    project,
                    column,
                    iteration,
                    after,
                    limit,
                }
            );
            return cx.list(
                &rows.items,
                "ID\t仓库\t编号\t列\t迭代\t位置\t标题\t备注",
                |i| {
                    let title = i.item.as_ref().map_or("", |item| item.title.as_str());
                    format!(
                        "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        i.id, i.repo, i.number, i.column, i.iteration, i.position, title, i.note
                    )
                },
            );
        }
        ItemAction::Add {
            project,
            repository,
            number,
            column,
            iteration,
            note,
        } => rpc!(
            cx,
            add_project_item,
            ProjectItemInput {
                project,
                repo: repository,
                number,
                column,
                iteration,
                note,
            }
        ),
        ItemAction::Edit {
            project,
            id,
            column,
            iteration,
            position,
            note,
        } => {
            ensure!(
                column.is_some() || position.is_some() || note.is_some() || iteration.is_some(),
                "请提供要修改的字段"
            );
            rpc!(
                cx,
                update_project_item,
                ProjectItemPatch {
                    project,
                    id,
                    column,
                    iteration,
                    position,
                    note,
                }
            )
        }
        ItemAction::Delete { project, id, yes } => {
            ensure!(yes, "删除项目卡片需要 --yes");
            rpc!(cx, delete_project_item, ProjectItemKey { project, id });
            return cx.show(&json!({"deleted": id}), format!("已删除卡片 {id}"));
        }
    };
    cx.show(
        &value,
        format!(
            "卡片 {} · {}/{} · 列 {}",
            value.id, value.repo, value.number, value.column
        ),
    )
}
