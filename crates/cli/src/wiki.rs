// [INPUT]: 目标仓库、Wiki 路径、Markdown 文本或文件、版本号和导出目录
// [OUTPUT]: 页面、修订历史、分页结果与带清单的 Markdown 导出
// [POS]: 使用统一 gRPC 会话，导出文件名由客户端生成，不解释远端路径
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::{
    fs::{self, File},
    io::Read,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::Path,
};

#[derive(Subcommand)]
pub(super) enum Action {
    /// 新建页面，或用 --version 指定当前版本并替换标题和正文
    Put {
        path: String,
        #[arg(short, long)]
        title: String,
        #[arg(short, long, required_unless_present = "file", conflicts_with = "file")]
        body: Option<String>,
        /// UTF-8 Markdown 文件，- 表示标准输入
        #[arg(short, long)]
        file: Option<PathBuf>,
        #[arg(long, default_value_t = 0)]
        version: i64,
    },
    /// 查看当前页面或历史版本
    View {
        path: String,
        #[arg(long, default_value_t = 0)]
        version: i64,
    },
    /// 按路径、标题或正文字面量检索页面
    List {
        #[arg(short, long, default_value = "")]
        query: String,
        #[arg(long)]
        include_deleted: bool,
        #[arg(short = 'L', long, default_value_t = 50)]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long, default_value_t = 0)]
        snapshot: i64,
    },
    /// 从新到旧列出版本，包括删除记录
    History {
        path: String,
        #[arg(short = 'L', long, default_value_t = 50)]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        before: i64,
    },
    /// 删除当前页面并保留历史
    Delete {
        path: String,
        #[arg(long)]
        version: i64,
        #[arg(long)]
        yes: bool,
    },
    /// 将 --from 指定的旧版恢复为新版本，--version 指定当前版本
    Restore {
        path: String,
        #[arg(long)]
        version: i64,
        #[arg(long)]
        from: i64,
    },
    /// 把当前所有页面导出到新目录，包含 Markdown 和 manifest.jsonl
    Export { output: PathBuf },
}

fn read_body(body: Option<String>, file: Option<PathBuf>) -> Result<String> {
    if let Some(text) = body {
        return Ok(text);
    }
    let path = file.context("请提供 --body 或 --file")?;
    let mut source: Box<dyn Read> = if path == Path::new("-") {
        Box::new(io::stdin())
    } else {
        Box::new(File::open(path)?)
    };
    let mut text = String::new();
    source
        .by_ref()
        .take(256 * 1024 + 1)
        .read_to_string(&mut text)?;
    ensure!(text.len() <= 256 * 1024, "Wiki 正文超过 256 KiB");
    Ok(text)
}

fn show_rows(cx: &Client, rows: &[WikiPage]) -> Result<()> {
    cx.list(
        rows,
        "路径\t版本\t操作\t作者\t更新时间\t标题",
        |page| {
            format!(
                "{}\t{}\t{}\t{}\t{}\t{}",
                page.path, page.version, page.action, page.author, page.updated, page.title
            )
        },
    )
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    let repo = cx.repo(None)?;
    let page = match action {
        Action::Put {
            path,
            title,
            body,
            file,
            version,
        } => {
            let body = read_body(body, file)?;
            rpc!(
                cx,
                put_wiki_page,
                WikiEdit {
                    repo,
                    path,
                    title,
                    body,
                    version
                }
            )
        }
        Action::View { path, version } => {
            let entry = rpc!(
                cx,
                get_wiki_page,
                WikiKey {
                    repo,
                    path,
                    version
                }
            );
            return cx.show(
                &entry,
                format!(
                    "{} v{} · {} · {}\n{}\n\n{}",
                    entry.path, entry.version, entry.author, entry.action, entry.title, entry.body
                ),
            );
        }
        Action::List {
            query,
            include_deleted,
            limit,
            after,
            snapshot,
        } => {
            let result = rpc!(
                cx,
                list_wiki_pages,
                WikiQuery {
                    repo,
                    query,
                    include_deleted,
                    limit,
                    after,
                    snapshot,
                    include_body: false,
                }
            );
            if cx.options.json {
                return cx.show(&result, "");
            }
            if result.next != 0 {
                eprintln!(
                    "og: 下一页加 --after {} --snapshot {}",
                    result.next, result.snapshot
                );
            }
            return show_rows(cx, &result.pages);
        }
        Action::History {
            path,
            limit,
            before,
        } => {
            let result = rpc!(
                cx,
                list_wiki_history,
                WikiHistoryQuery {
                    repo,
                    path,
                    limit,
                    before
                }
            );
            if cx.options.json {
                return cx.show(&result, "");
            }
            if result.next != 0 {
                eprintln!("og: 下一页加 --before {}", result.next);
            }
            return show_rows(cx, &result.versions);
        }
        Action::Delete { path, version, yes } => {
            ensure!(yes, "删除 Wiki 页面需要 --yes");
            rpc!(
                cx,
                delete_wiki_page,
                WikiKey {
                    repo,
                    path,
                    version
                }
            )
        }
        Action::Restore {
            path,
            version,
            from,
        } => {
            rpc!(
                cx,
                restore_wiki_page,
                WikiRestore {
                    repo,
                    path,
                    version,
                    source_version: from
                }
            )
        }
        Action::Export { output } => return export(cx, repo, &output).await,
    };
    cx.show(
        &page,
        format!("{} v{} · {}", page.path, page.version, page.action),
    )
}

async fn export(cx: &mut Client, repo: String, output: &Path) -> Result<()> {
    let repo = cx.repository(repo).await?.id;
    let parent = output.parent().context("导出目标须为新目录")?;
    let mut query = WikiQuery {
        repo,
        include_body: true,
        limit: 10,
        ..Default::default()
    };
    let staging = tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)?;
    let mut manifest = File::create_new(staging.path().join("manifest.jsonl"))?;
    let mut count = 0_u64;
    loop {
        let entries = rpc!(cx, list_wiki_pages, query.clone());
        ensure!(
            (query.snapshot == 0 || entries.snapshot == query.snapshot)
                && (entries.next == 0
                    || (entries.next > query.after && entries.next <= entries.snapshot)),
            "服务端返回了无效的 Wiki 快照或游标"
        );
        for page in entries.pages {
            ensure!(
                page.repo == query.repo && page.action != "deleted",
                "Wiki 响应不属于本次导出"
            );
            count += 1;
            // 页面路径只进清单，避免目录穿越、平台保留名和大小写冲突。
            let file = format!("{count:06}.md");
            File::create_new(staging.path().join(&file))?.write_all(page.body.as_bytes())?;
            serde_json::to_writer(
                &mut manifest,
                &json!({
                    "file": file, "repo": page.repo, "snapshot": entries.snapshot, "path": page.path,
                    "version": page.version, "title": page.title, "author": page.author,
                    "updated": page.updated, "action": page.action, "source_version": page.source_version
                }),
            )?;
            writeln!(manifest)?;
        }
        query.snapshot = entries.snapshot;
        if entries.next == 0 {
            break;
        }
        query.after = entries.next;
    }
    drop(manifest);
    // 同一父目录内先独占创建目标，避免替换现有目录或跟随同名符号链接。
    fs::DirBuilder::new()
        .mode(0o700)
        .create(output)
        .context("导出目标须为新目录")?;
    if let Err(err) = fs::rename(staging.path(), output) {
        let _ = fs::remove_dir(output);
        return Err(err.into());
    }
    cx.show(
        &json!({"output": output, "pages": count, "snapshot": query.snapshot}),
        format!("已导出 {count} 篇 Wiki 到 {}", output.display()),
    )
}
