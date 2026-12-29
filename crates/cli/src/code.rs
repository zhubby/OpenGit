// [INPUT]: 仓库引用、提交、代码路径和引用规则
// [OUTPUT]: 代码内容、提交作者对应的账号、差异、引用变更、生效保护策略、签名结果与原子文件提交
// [POS]: 写分支时发送预期提交，避免覆盖并发变更
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_proto::api::CommitAction as Apply;

#[derive(Subcommand)]
pub(super) enum Branch {
    /// 查看分支
    List,
    /// 从指定版本创建分支
    Create {
        name: String,
        #[arg(long, default_value = "HEAD")]
        from: String,
    },
    /// 更新已有分支，必须提供预期旧提交
    Update {
        name: String,
        target: String,
        #[arg(long)]
        expected: String,
    },
    /// 按预期旧提交删除分支
    Delete {
        name: String,
        #[arg(long)]
        expected: String,
        #[arg(long)]
        yes: bool,
    },
    /// 查看可恢复的引用
    Deleted,
    /// 恢复指定版本，须使用完整引用名
    Restore { name: String, oid: String },
    /// 列出所有引用保护规则
    Rules,
    /// 查看分支或标签的生效规则和当前身份的名单权限
    Policy { name: String },
    /// 设置或替换一条保护规则，需提供完整引用匹配式
    Protect {
        pattern: String,
        #[arg(long)]
        require_mr: bool,
        #[arg(long, default_value_t = 0)]
        approvals: i64,
        #[arg(long, value_delimiter = ',')]
        checks: Vec<String>,
        #[arg(long, value_delimiter = ',')]
        merge_checks: Vec<String>,
        #[arg(long)]
        resolve_threads: bool,
        #[arg(long)]
        deny_force: bool,
        #[arg(long)]
        deny_delete: bool,
        #[arg(long, value_delimiter = ',')]
        push_allow: Vec<String>,
        #[arg(long, value_delimiter = ',')]
        merge_allow: Vec<String>,
        #[arg(long)]
        up_to_date: bool,
        #[arg(long)]
        signed: bool,
        #[arg(long)]
        codeowners: bool,
    },
    /// 删除指定保护规则
    Unprotect {
        pattern: String,
        #[arg(long)]
        yes: bool,
    },
}

fn show_commit(cx: &Client, commit: Commit) -> Result<()> {
    cx.show(&commit, &commit.oid)
}

pub(super) async fn branch(cx: &mut Client, action: Branch) -> Result<()> {
    let repo = cx.repo(None)?;
    let (name, target, expected) = match action {
        Branch::List => {
            let refs = rpc!(
                cx,
                read_code,
                CodeQuery {
                    repo,
                    action: "refs".into(),
                    ..Default::default()
                }
            );
            if refs.truncated {
                eprintln!("og: 引用列表已截断");
            }
            let text = String::from_utf8(refs.data)?;
            let branches = text
                .lines()
                .filter_map(|l| l.strip_prefix("refs/heads/")?.split_once(' '))
                .collect::<Vec<_>>();
            return cx.list(&branches, "分支\t提交", |(name, id)| {
                format!("{name}\t{id}")
            });
        }
        Branch::Policy { name } => {
            let name = if name.starts_with("refs/") {
                name
            } else {
                format!("refs/heads/{name}")
            };
            let policy = rpc!(cx, get_ref_policy, RefTarget { repo, name });
            return cx.show(&policy, serde_json::to_string_pretty(&policy)?);
        }
        Branch::Rules => {
            let rules = rpc!(cx, list_ref_rules, Repo { repo });
            return cx.show(&rules.rules, serde_json::to_string_pretty(&rules.rules)?);
        }
        Branch::Protect {
            pattern,
            require_mr,
            approvals,
            checks,
            merge_checks,
            resolve_threads,
            deny_force,
            deny_delete,
            push_allow,
            merge_allow,
            up_to_date,
            signed,
            codeowners,
        } => {
            let entry = rpc!(
                cx,
                set_ref_rule,
                RefRule {
                    repo,
                    pattern,
                    require_mr,
                    approvals,
                    checks,
                    merge_checks,
                    resolve_threads,
                    deny_force,
                    deny_delete,
                    push_allow,
                    merge_allow,
                    up_to_date,
                    signed,
                    codeowners,
                    remove: false
                }
            );
            return cx.show(&entry, serde_json::to_string_pretty(&entry)?);
        }
        Branch::Unprotect { pattern, yes } => {
            ensure!(yes, "删除规则需要 --yes");
            let entry = rpc!(
                cx,
                set_ref_rule,
                RefRule {
                    repo,
                    pattern,
                    remove: true,
                    ..Default::default()
                }
            );
            return cx.show(&entry, format!("已删除 {}", entry.pattern));
        }
        Branch::Deleted => {
            let refs = rpc!(cx, list_deleted_refs, Repo { repo });
            return cx.list(&refs.refs, "引用\t提交\t到期", |r| {
                format!("{}\t{}\t{}", r.name, r.oid, r.expires)
            });
        }
        Branch::Restore { name, oid } => {
            let commit = rpc!(
                cx,
                restore_ref,
                RefChange {
                    repo,
                    name,
                    target: oid,
                    ..Default::default()
                }
            );
            return show_commit(cx, commit);
        }
        Branch::Create { name, from } => {
            ensure!(!from.is_empty(), "源版本不能为空");
            (name, from, String::new())
        }
        Branch::Update {
            name,
            target,
            expected,
        } => {
            ensure!(
                !target.is_empty() && !expected.is_empty(),
                "目标版本与旧提交不能为空"
            );
            (name, target, expected)
        }
        Branch::Delete {
            name,
            expected,
            yes,
        } => {
            ensure!(yes, "删除分支需要 --yes");
            (name, String::new(), expected)
        }
    };
    let result = rpc!(
        cx,
        change_ref,
        RefChange {
            repo,
            name: format!("refs/heads/{name}"),
            target,
            expected
        }
    );
    show_commit(cx, result)
}

#[derive(Subcommand)]
pub(super) enum Code {
    /// 列出分支和标签
    Refs,
    /// 查看文件目录
    Tree {
        path: Option<String>,
        #[arg(long)]
        revision: Option<String>,
    },
    /// 查看文件，-o 可无损保存到新文件
    File {
        path: String,
        #[arg(long)]
        revision: Option<String>,
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
    /// 逐行查看提交来源
    Blame {
        path: String,
        #[arg(long)]
        revision: Option<String>,
    },
    /// 搜索代码
    Search {
        query: String,
        #[arg(long)]
        revision: Option<String>,
    },
    /// 查看项目安全策略
    Security {
        #[arg(long)]
        revision: Option<String>,
    },
    /// 下载归档到新文件
    Archive {
        #[arg(short, long)]
        output: PathBuf,
        #[arg(long, default_value = "HEAD")]
        revision: String,
    },
}
async fn query(cx: &mut Client, request: CodeQuery, output: Option<PathBuf>) -> Result<()> {
    let log = request.action == "log";
    let data = rpc!(cx, read_code, request);
    if let Some(path) = output {
        ensure!(!data.truncated, "文件超过服务端上限，未保存");
        let mut temp = new_file(&path)?;
        temp.write_all(&data.data)?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(&path)?;
        return cx.show(&json!({"path":path,"oid":data.oid}), path.display());
    }
    if data.truncated {
        eprintln!("og: 结果超出服务端上限，输出已截断");
    }
    let text = String::from_utf8_lossy(&data.data);
    let mut value = json!({"oid":data.oid,"data":text,"truncated":data.truncated});
    if log {
        value["author_logins"] = json!(data.author_logins);
    }
    cx.show(&value, &text)
}
fn new_file(path: &std::path::Path) -> Result<tempfile::NamedTempFile> {
    ensure!(!path.try_exists()?, "目标文件已存在");
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    Ok(tempfile::NamedTempFile::new_in(parent)?)
}
pub(super) async fn download(
    cx: &mut Client,
    mut stream: tonic::Streaming<Chunk>,
    path: PathBuf,
) -> Result<()> {
    let mut file = new_file(&path)?;
    while let Some(chunk) = stream.message().await? {
        file.write_all(&chunk.data)?;
    }
    file.as_file().sync_all()?;
    file.persist_noclobber(&path)?;
    cx.show(&json!({"path":path}), path.display())
}
pub(super) async fn run(cx: &mut Client, action: Code) -> Result<()> {
    let mut request = CodeQuery {
        repo: cx.repo(None)?,
        ..Default::default()
    };
    let (kind, revision, output) = match action {
        Code::Refs => ("refs", None, None),
        Code::Tree { path, revision } => {
            request.path = path.unwrap_or_default();
            ("tree", revision, None)
        }
        Code::File {
            path,
            revision,
            output,
        } => {
            request.path = path;
            ("file", revision, output)
        }
        Code::Blame { path, revision } => {
            request.path = path;
            ("blame", revision, None)
        }
        Code::Search { query, revision } => {
            request.query = query;
            ("search", revision, None)
        }
        Code::Security { revision } => ("security", revision, None),
        Code::Archive { revision, output } => {
            request.revision = revision;
            let stream = rpc!(cx, archive, request);
            return download(cx, stream, output).await;
        }
    };
    request.action = kind.into();
    request.revision = revision.unwrap_or_default();
    query(cx, request, output).await
}
pub(super) async fn compare(
    cx: &mut Client,
    base: String,
    revision: String,
    path: String,
) -> Result<()> {
    let repo = cx.repo(None)?;
    query(
        cx,
        CodeQuery {
            repo,
            action: "diff".into(),
            revision,
            base,
            path,
            ..Default::default()
        },
        None,
    )
    .await
}

#[derive(Args)]
pub(super) struct ApplyArgs {
    oid: String,
    #[arg(short, long)]
    branch: String,
    #[arg(long)]
    expected: String,
    #[arg(long, default_value_t = 0)]
    mainline: u32,
}

#[derive(Subcommand)]
pub(super) enum CommitAction {
    /// 查看单次提交
    View {
        #[arg(default_value = "HEAD")]
        revision: String,
    },
    /// 按版本或路径查看历史
    List {
        #[arg(long, default_value = "HEAD")]
        revision: String,
        #[arg(long, default_value = "")]
        path: String,
        #[arg(long, default_value_t = 0)]
        skip: i64,
        #[arg(long,short='L',default_value_t=30,value_parser=clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 验证签名
    Verify {
        #[arg(default_value = "HEAD")]
        revision: String,
    },
    /// 应用已有提交
    CherryPick(ApplyArgs),
    /// 反向应用已有提交
    Revert(ApplyArgs),
    /// 将多个文件作为一次提交写入
    Create {
        #[arg(short, long)]
        branch: String,
        #[arg(long)]
        expected: String,
        #[arg(short, long)]
        message: String,
        #[arg(long, value_name = "PATH=FILE")]
        put: Vec<String>,
        #[arg(long, value_name = "PATH")]
        delete: Vec<String>,
    },
}

pub(super) async fn commit(cx: &mut Client, action: CommitAction) -> Result<()> {
    let repo = cx.repo(None)?;
    let revert = matches!(action, CommitAction::Revert(_));
    let result = match action {
        CommitAction::View { revision } => {
            return query(
                cx,
                CodeQuery {
                    repo,
                    action: "log".into(),
                    revision,
                    limit: 1,
                    ..Default::default()
                },
                None,
            )
            .await;
        }
        CommitAction::List {
            revision,
            path,
            skip,
            limit,
        } => {
            return query(
                cx,
                CodeQuery {
                    repo,
                    action: "log".into(),
                    revision,
                    path,
                    skip,
                    limit,
                    ..Default::default()
                },
                None,
            )
            .await;
        }
        CommitAction::Verify { revision } => {
            let signature = rpc!(
                cx,
                verify_signature,
                CodeQuery {
                    repo,
                    revision,
                    ..Default::default()
                }
            );
            return cx.show(&signature, serde_json::to_string_pretty(&signature)?);
        }
        CommitAction::CherryPick(args) | CommitAction::Revert(args) => {
            rpc!(
                cx,
                apply_commit,
                Apply {
                    repo,
                    branch: args.branch,
                    expected: args.expected,
                    oid: args.oid,
                    revert,
                    mainline: args.mainline
                }
            )
        }
        CommitAction::Create {
            branch,
            expected,
            message,
            put,
            delete,
        } => {
            let mut files = Vec::new();
            let change = |path, content, delete| FileChange {
                repo: repo.clone(),
                branch: branch.clone(),
                path,
                content,
                message: message.clone(),
                expected: expected.clone(),
                delete,
            };
            let mut remaining = 4 * 1024 * 1024;
            for mapping in put {
                use std::io::Read;
                let (path, file) = mapping
                    .split_once('=')
                    .context("请用 --put 仓库路径=本地路径")?;
                let mut bytes = Vec::new();
                std::fs::File::open(file)?
                    .take(remaining + 1)
                    .read_to_end(&mut bytes)?;
                ensure!(bytes.len() as u64 <= remaining, "文件总大小超过 4 MiB");
                remaining -= bytes.len() as u64;
                files.push(change(path.into(), bytes, false));
            }
            for path in delete {
                files.push(change(path, Vec::new(), true));
            }
            ensure!(!files.is_empty(), "至少提供一次 --put 或 --delete");
            rpc!(cx, commit_files, FileBatch { files })
        }
    };
    show_commit(cx, result)
}
