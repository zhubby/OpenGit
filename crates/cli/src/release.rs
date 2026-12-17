// [INPUT]: 版本元数据、草稿、附件路径与 SHA-256 摘要
// [OUTPUT]: 版本管理和有界流式附件传输
// [POS]: 发布携带草稿版本，下载通过校验后才创建目标文件
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_stream::wrappers::ReceiverStream;

#[derive(Subcommand)]
pub(super) enum Action {
    /// 创建版本。上传附件前请先创建草稿
    Create {
        tag: String,
        #[arg(short = 't', long)]
        title: Option<String>,
        #[arg(short = 'n', long, default_value = "")]
        notes: String,
        #[arg(long, default_value = "")]
        target: String,
        #[arg(short = 'd', long)]
        draft: bool,
        #[arg(short = 'p', long)]
        prerelease: bool,
    },
    /// 查看版本与附件。省略标签时显示最新稳定版本
    View { tag: Option<String> },
    /// 列出版本
    List,
    /// 发布草稿
    Publish { tag: String },
    /// 将本地文件上传至草稿
    Upload { tag: String, file: PathBuf },
    /// 下载单个附件。已有文件不会被覆盖
    Download {
        tag: String,
        name: String,
        #[arg(short = 'o', long)]
        output: Option<PathBuf>,
    },
    /// 删除版本并保留 Git 标签，须加 --yes
    Delete {
        tag: String,
        #[arg(long)]
        yes: bool,
    },
}

fn summary(r: &Release) -> String {
    let state = if r.draft {
        "草稿"
    } else if r.prerelease {
        "预发布"
    } else {
        "已发布"
    };
    format!("{}\t{}\t{}", r.tag, state, r.name)
}

pub(super) async fn run(cx: &mut Client, cmd: Action) -> Result<()> {
    let repo = cx.repo(None)?;
    let key = |tag| ReleaseKey {
        repo: repo.clone(),
        tag,
    };
    let r = match cmd {
        Action::List => {
            let data = rpc!(cx, list_releases, Repo { repo });
            return cx.list(&data.releases, "标签\t状态\t标题", summary);
        }
        Action::Create {
            tag,
            title,
            notes,
            target,
            draft,
            prerelease,
        } => {
            let name = title.unwrap_or_else(|| tag.clone());
            rpc!(
                cx,
                create_release,
                Release {
                    repo,
                    tag,
                    name,
                    body: notes,
                    draft,
                    prerelease,
                    target,
                    ..Default::default()
                }
            )
        }
        Action::View { tag } => {
            let r = rpc!(cx, get_release, key(tag.unwrap_or_default()));
            let assets = rpc!(cx, list_assets, key(r.tag.clone())).assets;
            let mut text = format!("{}\n{}", summary(&r), r.body);
            for a in &assets {
                text.push_str(&format!("\n{} · {} B · {}", a.name, a.size, a.sha256));
            }
            return cx.show(&json!({"release":r,"assets":assets}), text);
        }
        Action::Publish { tag } => {
            let mut draft = rpc!(cx, get_release, key(tag));
            ensure!(draft.draft, "版本已经发布");
            draft.draft = false;
            rpc!(cx, update_release, draft)
        }
        Action::Delete { tag, yes } => {
            ensure!(yes, "删除版本需要 --yes");
            rpc!(cx, delete_release, key(tag.clone()));
            return cx.show(
                &json!({"deleted":tag}),
                format!("已删除 {tag}，保留 Git 标签"),
            );
        }
        Action::Upload { tag, file } => return upload(cx, repo, tag, file).await,
        Action::Download { tag, name, output } => {
            return download(cx, key(tag), name, output).await;
        }
    };
    cx.show(&r, summary(&r))
}

async fn upload(cx: &mut Client, repo: String, tag: String, file: PathBuf) -> Result<()> {
    let name = file
        .file_name()
        .and_then(|n| n.to_str())
        .context("文件名需要 UTF-8")?
        .to_owned();
    let mut file = tokio::fs::File::open(file).await?;
    let meta = file.metadata().await?;
    ensure!(meta.is_file(), "请指定普通文件");
    let size = i64::try_from(meta.len())?;
    let asset = Asset {
        repo,
        tag,
        name,
        size,
        ..Default::default()
    };
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    tx.send(Chunk {
        meta: Some(asset),
        data: vec![],
    })
    .await?;
    let req = cx.request(ReceiverStream::new(rx))?;
    let sender = async move {
        let mut hash = Sha256::new();
        loop {
            let mut data = vec![0; 65536];
            let n = file.read(&mut data).await?;
            if n == 0 {
                break;
            }
            data.truncate(n);
            hash.update(&data);
            if tx.send(Chunk { meta: None, data }).await.is_err() {
                break;
            }
        }
        Ok::<_, anyhow::Error>(hex::encode(hash.finalize()))
    };
    let (result, digest) = tokio::try_join!(
        async { Ok::<_, anyhow::Error>(cx.api.upload(req).await?.into_inner()) },
        sender
    )?;
    ensure!(
        result.size == size && result.sha256 == digest,
        "上传摘要不匹配"
    );
    cx.show(
        &result,
        format!("{} · {} B · {}", result.name, result.size, result.sha256),
    )
}

async fn download(
    cx: &mut Client,
    key: ReleaseKey,
    name: String,
    output: Option<PathBuf>,
) -> Result<()> {
    ensure!(
        !name.is_empty() && !name.contains(['/', '\\']) && !matches!(name.as_str(), "." | ".."),
        "附件名无效"
    );
    let asset = rpc!(cx, list_assets, key.clone())
        .assets
        .into_iter()
        .find(|a| a.name == name)
        .context("未找到附件")?;
    let path = output.unwrap_or_else(|| PathBuf::from(&name));
    ensure!(!path.try_exists()?, "目标文件已存在");
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    let tmp = tempfile::NamedTempFile::new_in(dir)?;
    let mut file = tokio::fs::File::from_std(tmp.reopen()?);
    let mut hash = Sha256::new();
    let mut stream = rpc!(
        cx,
        download,
        AssetKey {
            repo: key.repo,
            tag: key.tag,
            name
        }
    );
    let mut size = 0;
    while let Some(chunk) = stream.message().await? {
        size += chunk.data.len() as i64;
        ensure!(size <= asset.size, "附件长度异常");
        hash.update(&chunk.data);
        file.write_all(&chunk.data).await?;
    }
    ensure!(
        size == asset.size && hex::encode(hash.finalize()) == asset.sha256,
        "附件校验失败"
    );
    file.flush().await?;
    file.sync_all().await?;
    drop(file);
    tmp.persist_noclobber(&path)?;
    cx.show(&asset, format!("{} · {}", path.display(), asset.sha256))
}
