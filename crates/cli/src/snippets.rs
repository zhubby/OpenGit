// [INPUT]: 可省略但不可为空的仓库选项、片段标识、预期版本与本地 UTF-8 文件
// [OUTPUT]: 私有或共享片段、检索和版本摘要、文本或 JSON 内容
// [POS]: 仅显式 -R 才选择共享范围，避免从 Git origin 自动公开个人文件
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::{fmt::Write as _, fs::File, io::Read};

#[derive(Subcommand)]
pub(super) enum Action {
    /// 创建个人私有片段，显式传 -R 则共享到该仓库
    Create {
        #[arg(long, short = 't')]
        title: String,
        /// UTF-8 文件，可多次指定，使用路径末段作为文件名
        #[arg(long = "file", short = 'f', required = true)]
        files: Vec<PathBuf>,
    },
    /// 列出个人片段或 -R 仓库片段，可按标题、文件名和正文检索
    List {
        #[arg(long, short = 'q', default_value = "")]
        query: String,
        /// 上一页末项 ID
        #[arg(long, default_value = "")]
        after: String,
        #[arg(long, short = 'L', default_value_t = 50, value_parser = clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 查看完整片段，默认最新版本
    View {
        id: String,
        #[arg(long, default_value_t = 0)]
        version: i64,
    },
    /// 列出历史版本，按版本号升序
    History {
        id: String,
        /// 上一页末项版本号
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long, short = 'L', default_value_t = 50, value_parser = clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 按当前版本修改标题或替换整组文件
    Edit {
        id: String,
        #[arg(long, value_parser = clap::value_parser!(i64).range(1..))]
        version: i64,
        #[arg(long, short = 't')]
        title: Option<String>,
        /// 省略时保留原文件，指定时须传入新版本的全部文件
        #[arg(long = "file", short = 'f')]
        files: Vec<PathBuf>,
    },
    /// 永久删除片段及所有历史版本
    Delete {
        id: String,
        #[arg(long, value_parser = clap::value_parser!(i64).range(1..))]
        version: i64,
        #[arg(long)]
        yes: bool,
    },
}

fn read_files(paths: &[PathBuf]) -> Result<Vec<SnippetFile>> {
    ensure!(paths.len() <= 16, "每个片段最多 16 个文件");
    let mut remaining = 256 * 1024;
    let mut files = Vec::with_capacity(paths.len());
    for path in paths {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .context("需要 UTF-8 文件名")?;
        let mut content = String::new();
        File::open(path)
            .with_context(|| format!("无法打开 {}", path.display()))?
            .take(remaining + 1)
            .read_to_string(&mut content)
            .with_context(|| format!("无法读取 {} 的 UTF-8 文本", path.display()))?;
        ensure!(
            content.len() as u64 <= remaining,
            "片段内容合计超过 256 KiB"
        );
        remaining -= content.len() as u64;
        files.push(SnippetFile {
            name: name.into(),
            content,
        });
    }
    Ok(files)
}

fn summaries(cx: &Client, rows: &Snippets) -> Result<()> {
    cx.list(
        &rows.snippets,
        "ID\t版本\t编辑者\t更新时间\t标题",
        |s| {
            format!(
                "{}\t{}\t{}\t{}\t{}",
                s.id, s.version, s.editor, s.updated, s.title
            )
        },
    )
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    let repo = match &cx.options.repo {
        Some(repo) if repo.trim().is_empty() => bail!("指定 -R 时仓库名不能为空"),
        Some(repo) => repo.clone(),
        None => String::new(),
    };
    match action {
        Action::Create { title, files } => {
            let s = rpc!(
                cx,
                create_snippet,
                NewSnippet {
                    repo,
                    title,
                    files: read_files(&files)?
                }
            );
            cx.show(&s, format!("已创建片段 {} v{}", s.id, s.version))
        }
        Action::List {
            query,
            after,
            limit,
        } => {
            let rows = rpc!(
                cx,
                list_snippets,
                SnippetQuery {
                    repo,
                    query,
                    after,
                    limit
                }
            );
            summaries(cx, &rows)
        }
        Action::View { id, version } => {
            let s = rpc!(cx, get_snippet, SnippetKey { repo, id, version });
            let mut text = format!("{} v{}\t{}\n{}", s.id, s.version, s.editor, s.title);
            for file in &s.files {
                write!(text, "\n\n--- {} ---\n{}", file.name, file.content)?;
            }
            cx.show(&s, text)
        }
        Action::History { id, after, limit } => {
            let rows = rpc!(
                cx,
                list_snippet_versions,
                SnippetHistory {
                    repo,
                    id,
                    after,
                    limit
                }
            );
            summaries(cx, &rows)
        }
        Action::Edit {
            id,
            version,
            title,
            files,
        } => {
            ensure!(
                title.is_some() || !files.is_empty(),
                "请指定 --title 或 --file"
            );
            let s = rpc!(
                cx,
                update_snippet,
                SnippetPatch {
                    repo,
                    id,
                    version,
                    title,
                    files: read_files(&files)?
                }
            );
            cx.show(&s, format!("已更新片段 {} v{}", s.id, s.version))
        }
        Action::Delete { id, version, yes } => {
            ensure!(yes, "删除片段及所有历史版本需要 --yes");
            rpc!(
                cx,
                delete_snippet,
                SnippetKey {
                    repo,
                    id: id.clone(),
                    version
                }
            );
            cx.show(&json!({"deleted": id}), format!("已删除片段 {id}"))
        }
    }
}
