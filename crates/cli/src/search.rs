// [INPUT]: 代码搜索条件、保存查询名称和 gRPC 会话
// [OUTPUT]: 搜索命中、分页与扫描状态、保存查询定义和退出状态
// [POS]: 查询条件通过版本化 OpenGit gRPC 接口执行
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[derive(Subcommand)]
pub(super) enum Action {
    /// 执行一次代码搜索
    Run {
        query: String,
        #[arg(long, value_delimiter = ',')]
        repos: Vec<String>,
        #[arg(long, default_value = "")]
        revision: String,
        #[arg(long, default_value = "")]
        path: String,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long, short = 'L', default_value_t = 50)]
        limit: i64,
    },
    /// 保存搜索条件并覆盖已有版本
    Save {
        name: String,
        query: String,
        #[arg(long, value_delimiter = ',')]
        repos: Vec<String>,
        #[arg(long, default_value = "")]
        revision: String,
        #[arg(long, default_value = "")]
        path: String,
        #[arg(long, default_value_t = 0)]
        version: i64,
    },
    /// 列出保存查询
    List {
        #[arg(long, default_value = "")]
        after: String,
        #[arg(long, short = 'L', default_value_t = 50)]
        limit: i64,
    },
    /// 查看已保存的查询定义与版本
    View { name: String },
    /// 按当前权限执行已保存的查询
    Rerun {
        name: String,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long, short = 'L', default_value_t = 50)]
        limit: i64,
    },
    /// 删除保存查询
    Delete {
        name: String,
        #[arg(long)]
        yes: bool,
    },
}

fn condition(query: String, repos: Vec<String>, revision: String, path: String) -> CodeSearch {
    CodeSearch {
        repos,
        query,
        revision,
        path,
        ..Default::default()
    }
}

fn print_hits(cx: &Client, result: &SearchResults) -> Result<()> {
    if cx.options.json {
        return cx.show(result, "");
    }
    cx.list(&result.hits, "仓库\t路径\t行\t片段", |hit| {
        format!("{}\t{}\t{}\t{}", hit.repo, hit.path, hit.line, hit.snippet)
    })?;
    if result.truncated {
        eprintln!("og: 结果已截断，下一页加 --after {}", result.next);
    }
    if result.incomplete {
        eprintln!("og: 扫描不完整，可缩小仓库或路径范围后重试");
    }
    Ok(())
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    match action {
        Action::Run {
            query,
            repos,
            revision,
            path,
            after,
            limit,
        } => {
            let mut request = condition(query, repos, revision, path);
            request.after = after;
            request.limit = limit;
            let result = rpc!(cx, search_code, request);
            print_hits(cx, &result)
        }
        Action::Save {
            name,
            query,
            repos,
            revision,
            path,
            version,
        } => {
            let saved = rpc!(
                cx,
                save_search,
                SavedSearch {
                    name,
                    search: Some(condition(query, repos, revision, path)),
                    version,
                    ..Default::default()
                }
            );
            cx.show(
                &saved,
                format!("已保存查询 {} v{}", saved.name, saved.version),
            )
        }
        Action::List { after, limit } => {
            let rows = rpc!(cx, list_saved_searches, SearchPage { after, limit });
            cx.list(&rows.searches, "名称\t版本\t更新时间", |search| {
                format!("{}\t{}\t{}", search.name, search.version, search.updated)
            })
        }
        Action::View { name } => {
            let saved = rpc!(cx, get_saved_search, SearchKey { name });
            let search = saved.search.as_ref().context("服务端未返回查询条件")?;
            let repos = if search.repos.is_empty() {
                "所有可读仓库".to_owned()
            } else {
                search.repos.join(",")
            };
            let revision = if search.revision.is_empty() {
                "HEAD"
            } else {
                &search.revision
            };
            let path = if search.path.is_empty() {
                "/"
            } else {
                &search.path
            };
            cx.show(
                &saved,
                format!(
                    "{} v{}\n查询\t{}\n仓库\t{repos}\n引用\t{revision}\n路径\t{path}",
                    saved.name, saved.version, search.query
                ),
            )
        }
        Action::Rerun { name, after, limit } => {
            let result = rpc!(cx, run_saved_search, SearchRun { name, after, limit });
            print_hits(cx, &result)
        }
        Action::Delete { name, yes } => {
            ensure!(yes, "删除保存查询需要 --yes");
            rpc!(cx, delete_saved_search, SearchKey { name: name.clone() });
            cx.show(&json!({"deleted": name}), format!("已删除查询 {name}"))
        }
    }
}
