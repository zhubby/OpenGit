// [INPUT]: 仓库定位、讨论区命令、主题和回复 ID 及读取时的版本
// [OUTPUT]: 分类、主题、回复、采纳和关闭状态及只写令牌的最小回执
// [POS]: og discussion 通过 gRPC 操作仓库讨论，独立于工作项评论
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[derive(Args)]
pub(super) struct PageArgs {
    /// 上一页最后一条记录的 ID
    #[arg(long, default_value_t = 0)]
    after: i64,
    #[arg(short = 'L', long, default_value_t = 30, value_parser = clap::value_parser!(i64).range(1..=50))]
    limit: i64,
}

#[derive(Args)]
pub(super) struct TopicArgs {
    /// 讨论主题 ID
    id: i64,
    /// 最近查看的主题版本，回复变动也会更新此版本
    #[arg(long)]
    version: i64,
}

impl TopicArgs {
    fn patch(self, repo: String) -> ForumTopicPatch {
        ForumTopicPatch {
            repo,
            id: self.id,
            version: self.version,
            ..Default::default()
        }
    }
}

#[derive(Args)]
pub(super) struct ReplyArgs {
    /// 讨论主题 ID
    topic: i64,
    /// 回复 ID
    id: i64,
    /// 最近查看的回复版本
    #[arg(long)]
    version: i64,
}

#[derive(Subcommand)]
pub(super) enum Category {
    /// 查看可用分类
    List,
    /// 创建分类
    Create { name: String },
    /// 删除空分类
    Delete {
        name: String,
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum Action {
    /// 管理讨论分类
    #[command(subcommand)]
    Category(Category),
    /// 发起讨论
    Create {
        #[arg(short, long)]
        title: String,
        #[arg(short, long)]
        body: String,
        #[arg(short, long, default_value = "general")]
        category: String,
    },
    /// 按分类、状态筛选，搜索标题、正文和回复
    List {
        #[arg(short, long, default_value = "")]
        category: String,
        #[arg(short, long, default_value = "open", value_parser = ["open", "closed", "all"])]
        state: String,
        #[arg(short = 'S', long, default_value = "")]
        search: String,
        #[command(flatten)]
        page: PageArgs,
    },
    /// 查看主题版本、正文和已采纳的回复 ID
    View { id: i64 },
    /// 编辑标题、正文或分类
    Edit {
        #[command(flatten)]
        topic: TopicArgs,
        #[arg(short, long)]
        title: Option<String>,
        #[arg(short, long)]
        body: Option<String>,
        #[arg(short, long)]
        category: Option<String>,
    },
    /// 关闭讨论，暂停编辑和回复
    Close(TopicArgs),
    /// 重开讨论
    Reopen(TopicArgs),
    /// 采纳一条回复
    Answer {
        #[command(flatten)]
        topic: TopicArgs,
        reply: i64,
    },
    /// 撤销采纳
    Unanswer(TopicArgs),
    /// 删除讨论及其全部回复
    Delete {
        #[command(flatten)]
        topic: TopicArgs,
        #[arg(long)]
        yes: bool,
    },
    /// 回复主题，或指定此主题中的另一条回复
    Reply {
        topic: i64,
        #[arg(short, long)]
        body: String,
        #[arg(long, default_value_t = 0)]
        reply_to: i64,
    },
    /// 分页查看讨论中的回复
    Replies {
        topic: i64,
        #[command(flatten)]
        page: PageArgs,
    },
    /// 修改自己的回复
    EditReply {
        #[command(flatten)]
        reply: ReplyArgs,
        #[arg(short, long)]
        body: String,
    },
    /// 删除无子回复且未被采纳的回复
    DeleteReply {
        #[command(flatten)]
        reply: ReplyArgs,
        #[arg(long)]
        yes: bool,
    },
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    let repo = cx.repo(None)?;
    let patch = match action {
        Action::Category(action) => return category(cx, repo, action).await,
        Action::Create {
            title,
            body,
            category,
        } => {
            let value = rpc!(
                cx,
                create_forum_topic,
                NewForumTopic {
                    repo,
                    title,
                    body,
                    category
                }
            );
            return show_topic(cx, &value);
        }
        Action::List {
            category,
            state,
            search,
            page,
        } => {
            let closed = match state.as_str() {
                "open" => Some(false),
                "closed" => Some(true),
                _ => None,
            };
            let values = rpc!(
                cx,
                list_forum_topics,
                ForumQuery {
                    repo,
                    category,
                    closed,
                    query: search,
                    after: page.after,
                    limit: page.limit
                }
            );
            return cx.list(
                &values.topics,
                "ID\t版本\t状态\t分类\t作者\t答案 ID\t标题",
                topic_line,
            );
        }
        Action::View { id } => {
            let value = rpc!(cx, get_forum_topic, ForumKey { repo, id });
            return show_topic(cx, &value);
        }
        Action::Delete { topic, yes } => {
            ensure!(yes, "删除讨论及全部回复需要 --yes");
            rpc!(
                cx,
                delete_forum_topic,
                ForumTopicDelete {
                    repo,
                    id: topic.id,
                    version: topic.version
                }
            );
            return cx.show(
                &json!({"deleted":topic.id}),
                format!("已删除讨论 {}", topic.id),
            );
        }
        Action::Edit {
            topic,
            title,
            body,
            category,
        } => {
            ensure!(
                title.is_some() || body.is_some() || category.is_some(),
                "请提供要修改的字段"
            );
            ForumTopicPatch {
                title,
                body,
                category,
                ..topic.patch(repo)
            }
        }
        Action::Close(topic) => ForumTopicPatch {
            closed: Some(true),
            ..topic.patch(repo)
        },
        Action::Reopen(topic) => ForumTopicPatch {
            closed: Some(false),
            ..topic.patch(repo)
        },
        Action::Answer { topic, reply } => {
            ensure!(reply > 0, "请提供有效的回复 ID");
            ForumTopicPatch {
                answer: Some(reply),
                ..topic.patch(repo)
            }
        }
        Action::Unanswer(topic) => ForumTopicPatch {
            answer: Some(0),
            ..topic.patch(repo)
        },
        Action::Reply {
            topic,
            body,
            reply_to,
        } => {
            let value = rpc!(
                cx,
                create_forum_reply,
                NewForumReply {
                    repo,
                    topic,
                    body,
                    reply_to
                }
            );
            return show_reply(cx, &value);
        }
        Action::Replies { topic, page } => {
            let result = rpc!(
                cx,
                list_forum_replies,
                ForumReplyQuery {
                    repo,
                    topic,
                    after: page.after,
                    limit: page.limit,
                }
            );
            return cx.list(
                &result.replies,
                "ID\t版本\t作者\t上级回复\t正文",
                |r| {
                    format!(
                        "{}\t{}\t{}\t{}\t{}",
                        r.id, r.version, r.author, r.reply_to, r.body
                    )
                },
            );
        }
        Action::EditReply { reply, body } => {
            let value = rpc!(
                cx,
                update_forum_reply,
                ForumReplyPatch {
                    repo,
                    topic: reply.topic,
                    id: reply.id,
                    version: reply.version,
                    body,
                }
            );
            return show_reply(cx, &value);
        }
        Action::DeleteReply { reply, yes } => {
            ensure!(yes, "删除回复需要 --yes");
            rpc!(
                cx,
                delete_forum_reply,
                ForumReplyDelete {
                    repo,
                    topic: reply.topic,
                    id: reply.id,
                    version: reply.version,
                }
            );
            return cx.show(
                &json!({"deleted":reply.id}),
                format!("已删除回复 {}", reply.id),
            );
        }
    };
    let value = rpc!(cx, update_forum_topic, patch);
    show_topic(cx, &value)
}

async fn category(cx: &mut Client, repo: String, action: Category) -> Result<()> {
    match action {
        Category::List => {
            let rows = rpc!(cx, list_forum_categories, Repo { repo });
            cx.list(&rows.categories, "分类", |r| r.name.clone())
        }
        Category::Create { name } => {
            let value = rpc!(cx, create_forum_category, ForumCategory { repo, name });
            cx.show(&value, format!("已创建分类 {}", value.name))
        }
        Category::Delete { name, yes } => {
            ensure!(yes, "删除分类需要 --yes");
            rpc!(
                cx,
                delete_forum_category,
                ForumCategory {
                    repo,
                    name: name.clone()
                }
            );
            cx.show(&json!({"deleted": name}), format!("已删除分类 {name}"))
        }
    }
}

fn topic_line(t: &ForumTopic) -> String {
    format!(
        "{}\t{}\t{}\t{}\t{}\t{}\t{}",
        t.id,
        t.version,
        if t.closed { "closed" } else { "open" },
        t.category,
        t.author,
        t.answer,
        t.title
    )
}

fn show_topic(cx: &Client, t: &ForumTopic) -> Result<()> {
    // 完整主题要求非空标题。只写令牌收到的默认字段不表示真实状态。
    if t.title.is_empty() {
        return cx.show(
            &json!({"repo": t.repo, "id": t.id, "version": t.version}),
            format!("已更新讨论 #{} · 版本 {}", t.id, t.version),
        );
    }
    let answer = if t.answer == 0 {
        "未采纳答案".to_owned()
    } else {
        format!("已采纳回复 {}", t.answer)
    };
    cx.show(
        t,
        format!(
            "#{} {}\n{} · {} · {} · 版本 {} · {}\n\n{}",
            t.id,
            t.title,
            t.category,
            t.author,
            if t.closed { "已关闭" } else { "开放" },
            t.version,
            answer,
            t.body
        ),
    )
}

fn show_reply(cx: &Client, r: &ForumReply) -> Result<()> {
    cx.show(
        r,
        format!(
            "回复 {} · {} · 版本 {}\n\n{}",
            r.id, r.author, r.version, r.body
        ),
    )
}
