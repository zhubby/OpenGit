// [INPUT]: 仓库定位、工作项编号和合并准入快照
// [OUTPUT]: Issue 多人指派与关联，MR 跨仓快照更新、评审历史分段续读与撤回标记、队列查询与重试、多策略合并
// [POS]: 共享编号先检查工作项类型，写入携带版本或提交 ID
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[derive(Args)]
pub(super) struct New {
    #[arg(short, long)]
    title: String,
    #[arg(short, long, default_value = "")]
    body: String,
    /// Issue 可重复指定或用逗号分隔，MR 只接受一人
    #[arg(short, long, value_delimiter = ',')]
    assignee: Vec<String>,
    #[arg(short, long, value_delimiter = ',')]
    label: Vec<String>,
    #[arg(short, long, default_value = "")]
    milestone: String,
}
impl New {
    fn item(mut self, repo: String) -> NewItem {
        let assignee = if self.assignee.len() == 1 {
            self.assignee.pop().unwrap_or_default()
        } else {
            String::new()
        };
        NewItem {
            repo,
            title: self.title,
            body: self.body,
            assignee,
            assignees: self.assignee,
            labels: self.label,
            milestone: self.milestone,
            ..Default::default()
        }
    }
}

#[derive(Subcommand)]
pub(super) enum Issue {
    /// 创建 Issue
    Create(New),
    /// 替换全部指派人，使用 --clear 清空
    Assign {
        number: i64,
        #[arg(value_delimiter = ',', required_unless_present = "clear")]
        logins: Vec<String>,
        #[arg(long, conflicts_with = "logins")]
        clear: bool,
    },
    /// 设置子任务、前置依赖或普通关联，使用 --remove 解除
    Link {
        number: i64,
        #[arg(value_parser = ["subtask", "depends-on", "related"])]
        relation: String,
        other: i64,
        /// 目标仓库，默认使用当前仓库
        #[arg(long, default_value = "", value_name = "OWNER/REPO")]
        target: String,
        #[arg(long)]
        remove: bool,
    },
    /// 查看本项作为任一端的全部可见关联
    Relations { number: i64 },
    #[command(flatten)]
    Shared(Shared),
}

#[derive(Subcommand)]
pub(super) enum Mr {
    /// 创建 MR。默认从当前分支合入仓库默认分支
    Create {
        #[command(flatten)]
        item: New,
        #[arg(short = 'H', long)]
        head: Option<String>,
        /// 从关联的派生仓库发起跨仓合并
        #[arg(long)]
        source: Option<String>,
        #[arg(short = 'B', long)]
        base: Option<String>,
        #[arg(short = 'd', long)]
        draft: bool,
        #[arg(short = 'r', long, value_delimiter = ',')]
        reviewer: Vec<String>,
        #[arg(long, value_delimiter = ',')]
        closes: Vec<i64>,
    },
    #[command(flatten)]
    Shared(Shared),
    /// 将原 Fork 分支上的指定提交发布为新评审快照
    Refresh {
        number: i64,
        /// 预期的现有快照版本，使用 mr versions 查看
        #[arg(long)]
        version: i64,
        /// 要发布的源分支完整提交 ID
        #[arg(long)]
        head: String,
    },
    /// 将草稿标记为待评审
    Ready { number: i64 },
    /// 检查准入条件和阻塞原因
    Status { number: i64 },
    /// 查看待检查的合并预览提交
    Preview { number: i64 },
    /// 按入队时间列出合并请求与失败退避
    Queue {
        /// 上一页返回的 next
        #[arg(long, default_value = "")]
        after: String,
        #[arg(short = 'L', long, default_value_t = 50, value_parser = clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 解除失败退避，按原排队人的权限和当前规则重新检查
    Retry { number: i64 },
    /// 取消排队的合并请求
    Cancel { number: i64 },
    /// 比较目标提交和源提交
    Diff {
        number: i64,
        #[arg(long)]
        version: Option<i64>,
    },
    /// 列出每次评审使用的提交和共同祖先
    Versions { number: i64 },
    /// 列出当前提交的检查
    Checks { number: i64 },
    /// 查看评审记录
    Reviews { number: i64 },
    /// 按版本从新到旧查看评审和行内讨论
    History {
        number: i64,
        /// 只列出此版本之前的快照
        #[arg(long, default_value_t = 0)]
        before: i64,
        /// 用上一页的 next_cursor 继续读取同一版本
        #[arg(long, conflicts_with = "before", default_value = "")]
        cursor: String,
        #[arg(short = 'L', long, default_value_t = 50, value_parser = clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 对当前源提交提交评审
    #[command(group(clap::ArgGroup::new("verdict").required(true).args(["approve","request_changes","comment"])))]
    Review {
        number: i64,
        #[arg(long, short = 'a')]
        approve: bool,
        #[arg(long, short = 'r')]
        request_changes: bool,
        #[arg(long, short = 'c')]
        comment: bool,
        #[arg(long, short = 'b', default_value = "")]
        body: String,
    },
    /// 合并已满足规则的 MR
    Merge {
        number: i64,
        #[arg(long, conflicts_with = "method")]
        squash: bool,
        #[arg(long,value_parser=["merge","squash","rebase","ff"])]
        method: Option<String>,
        /// 等待服务端准入检查通过后合并
        #[arg(long)]
        enqueue: bool,
        /// 仅合并指定的源提交
        #[arg(long)]
        match_head_commit: Option<String>,
    },
}

#[derive(Subcommand)]
pub(super) enum Shared {
    /// 筛选工作项，默认列出打开的条目
    List {
        #[arg(short,long,default_value="open",value_parser=["open","closed","merged","all"])]
        state: String,
        #[arg(long, default_value = "")]
        author: String,
        #[arg(short, long, default_value = "")]
        assignee: String,
        #[arg(short, long, default_value = "")]
        label: String,
        #[arg(long, default_value = "")]
        milestone: String,
        #[arg(short = 'S', long, default_value = "")]
        search: String,
        #[arg(long,short='L',default_value_t=30,value_parser=clap::value_parser!(i64).range(1..=200))]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        after: i64,
    },
    /// 查看详情，可附带评论
    View {
        number: i64,
        #[arg(long, short)]
        comments: bool,
    },
    /// 修改标题、正文或指派人
    Edit {
        number: i64,
        #[arg(short, long)]
        title: Option<String>,
        #[arg(short, long)]
        body: Option<String>,
        #[arg(short, long)]
        assignee: Option<String>,
    },
    /// 发表评论
    Comment {
        number: i64,
        #[arg(long, short)]
        body: String,
    },
    /// 关闭工作项
    Close { number: i64 },
    /// 重新打开工作项
    Reopen { number: i64 },
}

fn describe(item: &Item) -> String {
    let assigned = if !item.assignees.is_empty() {
        format!("\n指派给 @{}", item.assignees.join(", @"))
    } else if !item.assignee.is_empty() {
        format!("\n指派给 @{}", item.assignee)
    } else {
        String::new()
    };
    let branches = if item.kind == "mr" {
        format!(
            "\n{} → {}{}",
            item.head,
            item.base,
            if item.draft { " · 草稿" } else { "" }
        )
    } else {
        String::new()
    };
    format!(
        "#{} {} · {} · @{}{}{assigned}\n{}",
        item.number, item.title, item.state, item.author, branches, item.body
    )
}

async fn get(cx: &mut Client, key: &ItemKey, kind: &str) -> Result<Item> {
    let item = rpc!(cx, get_item, key.clone());
    ensure!(
        item.kind == kind,
        "#{} 是 {}，请使用 og {}",
        item.number,
        item.kind,
        item.kind
    );
    Ok(item)
}

async fn update(cx: &mut Client, key: ItemKey, kind: &str, patch: EditItem) -> Result<Item> {
    let item = get(cx, &key, kind).await?;
    Ok(rpc!(
        cx,
        update_item,
        EditItem {
            repo: key.repo,
            number: key.number,
            version: item.version,
            ..patch
        }
    ))
}

async fn shared(cx: &mut Client, repo: String, kind: &str, cmd: Shared) -> Result<()> {
    let key = |number| ItemKey {
        repo: repo.clone(),
        number,
    };
    let item = match cmd {
        Shared::List {
            state,
            author,
            assignee,
            label,
            milestone,
            search,
            limit,
            after,
        } => {
            let state = if state == "all" { String::new() } else { state };
            let data = rpc!(
                cx,
                list_items,
                Filter {
                    repo,
                    kind: kind.into(),
                    state,
                    author,
                    assignee,
                    label,
                    milestone,
                    query: search,
                    limit,
                    after
                }
            );
            return cx.list(&data.items, "编号\t状态\t标题\t作者", |i| {
                format!("#{}\t{}\t{}\t{}", i.number, i.state, i.title, i.author)
            });
        }
        Shared::View { number, comments } => {
            let item = get(cx, &key(number), kind).await?;
            if comments {
                let list = rpc!(cx, list_comments, key(number)).comments;
                let mut text = describe(&item);
                for c in &list {
                    text.push_str(&format!("\n\n@{}\n{}", c.author, c.body));
                }
                return cx.show(&json!({"item":item,"comments":list}), text);
            }
            item
        }
        Shared::Comment { number, body } => {
            get(cx, &key(number), kind).await?;
            let c = rpc!(
                cx,
                comment,
                Discussion {
                    repo,
                    number,
                    body,
                    ..Default::default()
                }
            );
            return cx.show(&c, format!("#{} · @{}\n{}", c.number, c.author, c.body));
        }
        Shared::Edit {
            number,
            title,
            body,
            assignee,
        } => {
            ensure!(
                title.is_some() || body.is_some() || assignee.is_some(),
                "请提供要修改的字段"
            );
            update(
                cx,
                key(number),
                kind,
                EditItem {
                    title,
                    body,
                    assignee,
                    ..Default::default()
                },
            )
            .await?
        }
        Shared::Close { number } | Shared::Reopen { number } => {
            let state = if matches!(cmd, Shared::Close { .. }) {
                "closed"
            } else {
                "open"
            };
            update(
                cx,
                key(number),
                kind,
                EditItem {
                    state: Some(state.into()),
                    ..Default::default()
                },
            )
            .await?
        }
    };
    cx.show(&item, describe(&item))
}

pub(super) async fn issue(cx: &mut Client, cmd: Issue) -> Result<()> {
    let repo = cx.repo(None)?;
    match cmd {
        Issue::Create(new) => {
            let item = rpc!(cx, create_issue, new.item(repo));
            cx.show(&item, describe(&item))
        }
        Issue::Assign { number, logins, .. } => {
            let key = ItemKey { repo, number };
            let item = get(cx, &key, "issue").await?;
            let result = rpc!(
                cx,
                set_assignees,
                Assignment {
                    repo: key.repo,
                    number,
                    version: item.version,
                    assignees: logins,
                }
            );
            cx.show(&result, describe(&result))
        }
        Issue::Link {
            number,
            relation,
            other,
            target,
            remove,
        } => {
            let link = IssueRelation {
                repo,
                number,
                relation,
                target,
                other,
                remove,
            };
            rpc!(cx, set_relation, link.clone());
            let action = if remove { "已解除" } else { "已关联" };
            cx.show(
                &link,
                format!(
                    "{action} #{number} {} {}#{other}",
                    link.relation, link.target
                ),
            )
        }
        Issue::Relations { number } => {
            let data = rpc!(cx, list_relations, ItemKey { repo, number });
            cx.list(&data.relations, "来源\t关系\t目标", |link| {
                format!(
                    "{}#{}\t{}\t{}#{}",
                    link.repo, link.number, link.relation, link.target, link.other
                )
            })
        }
        Issue::Shared(action) => shared(cx, repo, "issue", action).await,
    }
}

fn review_verdict(review: &Decision) -> String {
    if review.withdrawn {
        format!("{}（已撤回）", review.verdict)
    } else {
        review.verdict.clone()
    }
}

pub(super) async fn mr(cx: &mut Client, cmd: Mr) -> Result<()> {
    let repo = cx.repo(None)?;
    let key = |number| ItemKey {
        repo: repo.clone(),
        number,
    };
    let item = match cmd {
        Mr::Shared(action) => return shared(cx, repo, "mr", action).await,
        Mr::Create {
            item,
            head,
            source,
            base,
            draft,
            reviewer,
            closes,
        } => {
            ensure!(item.assignee.len() <= 1, "MR 只能指派给一人");
            let head = match head {
                Some(h) => h,
                None => repo::git_value(&["symbolic-ref", "--short", "HEAD"])
                    .context("请用 --head 指定源分支")?,
            };
            let base = match base {
                Some(b) => b,
                None => cx.repository(repo.clone()).await?.branch,
            };
            let input = NewItem {
                head,
                base,
                draft,
                reviewers: reviewer,
                closes,
                ..item.item(repo)
            };
            if let Some(source) = source {
                rpc!(
                    cx,
                    cross_merge,
                    CrossSpec {
                        source,
                        item: Some(input)
                    }
                )
            } else {
                rpc!(cx, create_merge_request, input)
            }
        }
        Mr::Preview { number } => {
            let result = rpc!(cx, merge_preview, key(number));
            return cx.show(&result, &result.oid);
        }
        Mr::Cancel { number } => {
            rpc!(cx, cancel_merge, key(number));
            return cx.show(
                &json!({"cancelled":number}),
                format!("已取消 #{number} 排队"),
            );
        }
        Mr::Refresh {
            number,
            version,
            head,
        } => {
            rpc!(
                cx,
                refresh_cross_merge,
                CrossUpdate {
                    repo,
                    number,
                    version,
                    head
                }
            )
        }
        Mr::Queue { after, limit } => {
            let page = rpc!(cx, list_merge_queue, MergeQueueQuery { repo, after, limit });
            if cx.options.json {
                return cx.show(&page, "");
            }
            if !page.next.is_empty() {
                eprintln!("og: 下一页加 --after {}", page.next);
            }
            return cx.list(
                &page.entries,
                "编号\t方法\t状态\t连续失败\t重试时间\t原因\t源提交",
                |v| {
                    let retry = if v.retry_at == 0 {
                        "-".into()
                    } else {
                        v.retry_at.to_string()
                    };
                    format!(
                        "#{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        v.number, v.method, v.state, v.failures, retry, v.reason, v.head
                    )
                },
            );
        }
        Mr::Retry { number } => {
            rpc!(cx, retry_merge, key(number));
            return cx.show(
                &json!({"retry_requested":true, "number":number}),
                format!("#{number} 已解除退避，等待下一轮检查"),
            );
        }
        Mr::Ready { number } => {
            update(
                cx,
                key(number),
                "mr",
                EditItem {
                    draft: Some(false),
                    ..Default::default()
                },
            )
            .await?
        }
        Mr::History {
            number,
            before,
            cursor,
            limit,
        } => {
            let page = rpc!(
                cx,
                list_review_history,
                ReviewHistoryQuery {
                    repo,
                    number,
                    before,
                    cursor: Some(cursor),
                    limit
                }
            );
            if cx.options.json {
                return cx.show(&page, "");
            }
            let mut lines = Vec::new();
            for group in page.versions {
                let v = group.snapshot.context("服务端未返回评审快照")?;
                lines.push(format!("版本 {} · {} → {}", v.version, v.head, v.base));
                for review in group.reviews {
                    lines.push(format!(
                        "  @{} · {} · {}",
                        review.reviewer,
                        review_verdict(&review),
                        review.body
                    ));
                }
                for comment in group.comments {
                    let location = if comment.path.is_empty() {
                        format!("回复 #{}", comment.reply_to)
                    } else {
                        format!("{}:{}", comment.path, comment.line)
                    };
                    let resolved = if comment.resolved {
                        " · 已解决"
                    } else {
                        ""
                    };
                    let outdated = if comment.outdated {
                        " · 已过期"
                    } else {
                        ""
                    };
                    lines.push(format!(
                        "  #{} @{} · {location}{resolved}{outdated} · {}",
                        comment.id, comment.author, comment.body
                    ));
                }
            }
            if let Some(cursor) = page.next_cursor {
                eprintln!("og: 继续本版本加 --cursor {cursor}");
            } else if page.next != 0 {
                eprintln!("og: 下一页加 --before {}", page.next);
            }
            return cx.show(
                &(),
                if lines.is_empty() {
                    "没有评审版本".into()
                } else {
                    lines.join("\n")
                },
            );
        }
        Mr::Reviews { number } => {
            get(cx, &key(number), "mr").await?;
            let rows = rpc!(cx, list_reviews, key(number));
            return cx.list(&rows.reviews, "评审人\t结论\t内容", |r| {
                format!("{}\t{}\t{}", r.reviewer, review_verdict(r), r.body)
            });
        }
        Mr::Status { number } => {
            let s = rpc!(cx, merge_status, key(number));
            let mut state = if s.reasons.is_empty() {
                "可以合并".into()
            } else {
                s.reasons.join(", ")
            };
            if s.invalid_codeowners {
                state.push_str("\n目标分支 CODEOWNERS 缺失或无效");
            } else if s.owner_rules > 0 {
                state.push_str(&format!(
                    "\nCODEOWNERS 已批准 {}/{} 条规则",
                    s.approved_owner_rules, s.owner_rules
                ));
                if !s.pending_owner_patterns.is_empty() {
                    state.push_str(&format!("，待批准 {}", s.pending_owner_patterns.join(", ")));
                }
            }
            return cx.show(
                &s,
                format!(
                    "#{number} · {state} · {} 票批准\n{} → {}",
                    s.approvals, s.head, s.base
                ),
            );
        }
        Mr::Checks { number } => {
            let revision = rpc!(cx, merge_status, key(number)).head;
            let checks = rpc!(
                cx,
                list_checks,
                CodeQuery {
                    repo,
                    revision,
                    ..Default::default()
                }
            );
            return cx.list(&checks.checks, "检查\t状态\t详情", |c| {
                format!("{}\t{}\t{}", c.name, c.status, c.details)
            });
        }
        Mr::Versions { number } => {
            let history = rpc!(cx, list_merge_versions, key(number));
            return cx.list(&history.versions, "版本\t源提交\t目标提交", |v| {
                format!("{}\t{}\t{}", v.version, v.head, v.base)
            });
        }
        Mr::Diff { number, version } => {
            let history = rpc!(cx, list_merge_versions, key(number));
            let status = history
                .versions
                .into_iter()
                .rev()
                .find(|v| version.is_none_or(|n| n == v.version))
                .context("找不到评审版本")?;
            let data = rpc!(
                cx,
                read_code,
                CodeQuery {
                    repo,
                    action: "diff".into(),
                    revision: status.head,
                    base: status.ancestor,
                    ..Default::default()
                }
            );
            if data.truncated {
                eprintln!("og: 差异超出服务端上限，输出已截断");
            }
            let patch = String::from_utf8_lossy(&data.data);
            return cx.show(&json!({"diff":patch,"truncated":data.truncated}), &patch);
        }
        Mr::Review {
            number,
            approve,
            request_changes,
            body,
            ..
        } => {
            let head = rpc!(cx, merge_status, key(number)).head;
            let verdict = if approve {
                "approve"
            } else if request_changes {
                "changes"
            } else {
                "comment"
            };
            let result = rpc!(
                cx,
                review,
                Decision {
                    repo,
                    number,
                    head,
                    verdict: verdict.into(),
                    body,
                    ..Default::default()
                }
            );
            return cx.show(&result, format!("#{number} · {verdict} · {}", result.head));
        }
        Mr::Merge {
            number,
            squash,
            method,
            enqueue,
            match_head_commit,
        } => {
            let s = rpc!(cx, merge_status, key(number));
            ensure!(
                match_head_commit.as_ref().is_none_or(|oid| oid == &s.head),
                "源提交已变化"
            );
            ensure!(
                enqueue || s.reasons.is_empty(),
                "无法合并 · {}",
                s.reasons.join(", ")
            );
            let spec = MergeSpec {
                repo,
                number,
                head: s.head,
                base: s.base,
                squash,
            };
            let method = method.unwrap_or_else(|| {
                if squash {
                    "squash".into()
                } else {
                    "merge".into()
                }
            });
            let merged = rpc!(
                cx,
                merge_with,
                MergePlan {
                    spec: Some(spec),
                    method,
                    enqueue
                }
            );
            if enqueue {
                return cx.show(
                    &json!({"queued":true,"item":merged}),
                    format!("已加入合并队列 #{number}"),
                );
            }
            merged
        }
    };
    cx.show(&item, describe(&item))
}
