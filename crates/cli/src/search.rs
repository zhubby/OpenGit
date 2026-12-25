// [INPUT]: 代码与符号搜索条件、保存查询名称、索引管理请求和 gRPC 会话
// [OUTPUT]: 搜索命中、分页与扫描状态、保存查询定义、索引状态和重建任务结果
// [POS]: 查询与索引管理通过版本化 OpenGit gRPC 接口执行
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::time::Duration;

#[derive(Subcommand)]
pub(super) enum Action {
    /// 管理持久搜索索引（需要实例管理员令牌）
    #[command(subcommand)]
    Index(IndexAction),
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
    /// 查找代码符号声明
    Symbols {
        /// 名称子串，可改用 --name 精确匹配
        #[arg(default_value = "")]
        query: String,
        #[arg(long, value_delimiter = ',')]
        repos: Vec<String>,
        #[arg(long, default_value = "")]
        name: String,
        #[arg(long, default_value = "")]
        kind: String,
        #[arg(long, default_value = "")]
        language: String,
        #[arg(long, default_value = "")]
        revision: String,
        #[arg(long, default_value = "")]
        path: String,
        #[arg(long, default_value = "")]
        cursor: String,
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
    /// 保存统一资源搜索条件
    SaveResources {
        name: String,
        query: String,
        #[arg(long, value_delimiter = ',')]
        kinds: Vec<String>,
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
    /// 按当前权限执行已保存的统一资源查询
    RerunResources {
        name: String,
        #[arg(long, default_value = "")]
        cursor: String,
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

#[derive(Subcommand)]
pub(super) enum IndexAction {
    /// 查看持久索引状态
    Status {
        /// 仓库 owner/name 或稳定 ID，省略时列出全部仓库
        #[arg(long, conflicts_with = "after")]
        repo: Option<String>,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long, short = 'L', default_value_t = 50)]
        limit: i64,
    },
    /// 为默认分支提交全量索引构建任务
    Rebuild {
        /// 仓库 owner/name 或稳定 ID，省略时使用全局 -R
        #[arg(long, conflicts_with = "all")]
        repo: Option<String>,
        /// 为全部仓库提交重建任务
        #[arg(long, conflicts_with = "repo")]
        all: bool,
        /// 等待所有任务完成
        #[arg(long)]
        wait: bool,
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

fn print_symbols(cx: &Client, result: &SearchSymbolsResults) -> Result<()> {
    if cx.options.json {
        return cx.show(result, "");
    }
    cx.list(
        &result.symbols,
        "仓库\t路径\t行\t名称\t类型\t语言\t签名",
        |symbol| {
            format!(
                "{}\t{}\t{}\t{}\t{}\t{}\t{}",
                symbol.repo,
                symbol.path,
                symbol.line,
                symbol.name,
                symbol.kind,
                symbol.language,
                symbol.signature
            )
        },
    )?;
    if result.truncated {
        if result.next_cursor.is_empty() {
            eprintln!("og: 结果已截断");
        } else {
            eprintln!("og: 结果已截断，下一页加 --cursor {}", result.next_cursor);
        }
    }
    if result.index_lag {
        eprintln!("og: 部分仓库未使用符号索引，已直接检索 Git");
    }
    if result.partial {
        eprintln!("og: 符号检索不完整，部分文件被跳过或扫描达到上限");
    }
    Ok(())
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    match action {
        Action::Index(action) => index(cx, action).await,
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
        Action::Symbols {
            query,
            repos,
            name,
            kind,
            language,
            revision,
            path,
            cursor,
            limit,
        } => {
            let result = rpc!(
                cx,
                search_symbols,
                SearchSymbolsRequest {
                    repos,
                    query,
                    name,
                    kind,
                    language,
                    revision,
                    path,
                    cursor,
                    limit,
                }
            );
            print_symbols(cx, &result)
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
        Action::SaveResources {
            name,
            query,
            kinds,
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
                    resources: Some(SearchResourcesRequest {
                        query,
                        kinds,
                        repos,
                        revision,
                        path,
                        ..Default::default()
                    }),
                    version,
                    ..Default::default()
                }
            );
            cx.show(
                &saved,
                format!("已保存统一资源查询 {} v{}", saved.name, saved.version),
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
        Action::RerunResources {
            name,
            cursor,
            limit,
        } => {
            let result = rpc!(
                cx,
                run_saved_resources_search,
                SearchResourcesRun {
                    name,
                    cursor,
                    limit
                }
            );
            cx.show(&result, "")
        }
        Action::Delete { name, yes } => {
            ensure!(yes, "删除保存查询需要 --yes");
            rpc!(cx, delete_saved_search, SearchKey { name: name.clone() });
            cx.show(&json!({"deleted": name}), format!("已删除查询 {name}"))
        }
    }
}

async fn index(cx: &mut Client, action: IndexAction) -> Result<()> {
    match action {
        IndexAction::Status { repo, after, limit } => {
            let repo = repo.or_else(|| cx.options.repo.clone()).unwrap_or_default();
            let statuses = rpc!(
                cx,
                get_search_index_status,
                SearchIndexQuery { repo, after, limit }
            );
            if cx.options.json {
                return cx.show(&statuses, "");
            }
            cx.list(
                &statuses.indexes,
                "仓库\t状态\t提交\t文档\t符号\t更新时间\t错误",
                |item| {
                    format!(
                        "{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        item.repo,
                        item.state,
                        item.revision,
                        item.documents,
                        if !item.symbols_ready {
                            "-".to_owned()
                        } else if item.symbols_partial {
                            format!("{} (部分)", item.symbols)
                        } else {
                            item.symbols.to_string()
                        },
                        item.updated,
                        item.error
                    )
                },
            )?;
            if statuses.truncated {
                eprintln!("og: 还有结果，下一页加 --after {}", statuses.next);
            }
            Ok(())
        }
        IndexAction::Rebuild { repo, all, wait } => {
            let repo = repo.or_else(|| cx.options.repo.clone()).unwrap_or_default();
            ensure!(all || !repo.is_empty(), "请指定 --repo、全局 -R 或 --all");
            ensure!(!all || repo.is_empty(), "--all 不能与仓库同时使用");
            let result = rpc!(cx, rebuild_search_index, SearchIndexRebuild { repo, all });
            let final_states = if wait {
                tokio::time::timeout(
                    Duration::from_secs(1800),
                    wait_for_index_tasks(cx, &result.task_ids),
                )
                .await
                .context("等待索引重建任务超时")??
            } else {
                Vec::new()
            };
            if cx.options.json {
                cx.show(
                    &json!({
                        "submitted": result.submitted,
                        "task_ids": result.task_ids,
                        "states": final_states.iter().map(|task| &task.state).collect::<Vec<_>>(),
                    }),
                    "",
                )?;
            } else {
                cx.show(
                    &result,
                    format!("已提交 {} 个索引重建任务", result.submitted),
                )?;
                if wait {
                    for task in &final_states {
                        eprintln!("og: {} {}", task.id, task.state);
                    }
                }
            }
            if final_states
                .iter()
                .any(|task| matches!(task.state.as_str(), "failed" | "cancelled"))
            {
                bail!("索引重建任务失败或已取消")
            }
            Ok(())
        }
    }
}

async fn wait_for_index_tasks(cx: &mut Client, ids: &[String]) -> Result<Vec<PlatformTask>> {
    let mut done = Vec::with_capacity(ids.len());
    for id in ids {
        loop {
            let task = rpc!(cx, get_platform_task, PlatformTaskKey { id: id.clone() });
            if matches!(task.state.as_str(), "succeeded" | "failed" | "cancelled") {
                done.push(task);
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
    Ok(done)
}
