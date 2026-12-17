// [INPUT]: 仓库定位、工作项编号和合并准入快照
// [OUTPUT]: Issue 和 MR 的查询、协作、评审与合并
// [POS]: 共享编号先检查工作项类型，写入携带版本或提交 ID
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[derive(Args)]
pub(super) struct New {
    #[arg(short, long)]
    title: String,
    #[arg(short, long, default_value = "")]
    body: String,
    #[arg(short, long, default_value = "")]
    assignee: String,
    #[arg(short, long, value_delimiter = ',')]
    label: Vec<String>,
    #[arg(short, long, default_value = "")]
    milestone: String,
}
impl New {
    fn item(self, repo: String) -> NewItem {
        NewItem {
            repo,
            title: self.title,
            body: self.body,
            assignee: self.assignee,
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
    /// 将草稿标记为待评审
    Ready { number: i64 },
    /// 检查准入条件和阻塞原因
    Status { number: i64 },
    /// 比较目标提交和源提交
    Diff { number: i64 },
    /// 列出当前提交的检查
    Checks { number: i64 },
    /// 查看评审记录
    Reviews { number: i64 },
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
        #[arg(long)]
        squash: bool,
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
        "#{} {} · {} · @{}{}\n{}",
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
        Issue::Shared(action) => shared(cx, repo, "issue", action).await,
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
            base,
            draft,
            reviewer,
            closes,
        } => {
            let head = match head {
                Some(h) => h,
                None => repo::git_value(&["symbolic-ref", "--short", "HEAD"])
                    .context("请用 --head 指定源分支")?,
            };
            let base = match base {
                Some(b) => b,
                None => cx.repository(repo.clone()).await?.branch,
            };
            rpc!(
                cx,
                create_merge_request,
                NewItem {
                    head,
                    base,
                    draft,
                    reviewers: reviewer,
                    closes,
                    ..item.item(repo)
                }
            )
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
        Mr::Reviews { number } => {
            get(cx, &key(number), "mr").await?;
            let rows = rpc!(cx, list_reviews, key(number));
            return cx.list(&rows.reviews, "评审人\t结论\t内容", |r| {
                format!("{}\t{}\t{}", r.reviewer, r.verdict, r.body)
            });
        }
        Mr::Status { number } => {
            let s = rpc!(cx, merge_status, key(number));
            let state = if s.reasons.is_empty() {
                "可以合并".into()
            } else {
                s.reasons.join(", ")
            };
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
        Mr::Diff { number } => {
            let status = rpc!(cx, merge_status, key(number));
            let data = rpc!(
                cx,
                read_code,
                CodeQuery {
                    repo,
                    action: "diff".into(),
                    revision: status.head,
                    base: status.base,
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
            match_head_commit,
        } => {
            let s = rpc!(cx, merge_status, key(number));
            ensure!(
                match_head_commit.as_ref().is_none_or(|oid| oid == &s.head),
                "源提交已变化"
            );
            ensure!(s.reasons.is_empty(), "无法合并 · {}", s.reasons.join(", "));
            rpc!(
                cx,
                merge,
                MergeSpec {
                    repo,
                    number,
                    head: s.head,
                    base: s.base,
                    squash
                }
            )
        }
    };
    cx.show(&item, describe(&item))
}
