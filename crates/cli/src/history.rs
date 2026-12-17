// [INPUT]: GitHub REST 离线数组或按依赖顺序排列的 JSONL 协作历史、来源仓库标识
// [OUTPUT]: 分批导入统计和按来源查询的编号映射
// [POS]: 只连接目标 OpenGit。服务端按稳定外部 ID 续传，不在本机存储凭证或进度
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use prost::Message;
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Read},
};

#[derive(Args)]
pub(super) struct Import {
    /// 本地历史文件
    file: PathBuf,
    /// 稳定来源，如 github.com/team/project
    #[arg(long)]
    source: String,
    /// github 读取离线 REST 数据，jsonl 逐行读取 HistoryRecord
    #[arg(long,default_value="jsonl",value_parser=["jsonl","github"])]
    format: String,
    /// 每次事务最多提交的记录数
    #[arg(long,default_value_t=50,value_parser=clap::value_parser!(u16).range(1..=100))]
    batch_size: u16,
}

#[derive(Args)]
pub(super) struct Status {
    #[arg(long, default_value = "")]
    source: String,
    /// 上一页末尾的 seq
    #[arg(long, default_value_t = 0)]
    after: i64,
    #[arg(long,default_value_t=50,value_parser=clap::value_parser!(i64).range(1..=200))]
    limit: i64,
}

pub(super) async fn status(cx: &mut Client, args: Status) -> Result<()> {
    let repo = cx.repo(None)?;
    let page = rpc!(
        cx,
        list_history_mappings,
        HistoryQuery {
            repo,
            source: args.source,
            after: args.after,
            limit: args.limit
        }
    );
    cx.list(
        &page.mappings,
        "SEQ\t来源\t类型\t外部 ID\t原编号\t本地编号\t记录 ID\t作者",
        |r| {
            format!(
                "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
                r.seq,
                r.source,
                r.kind,
                r.external_id,
                r.original_number,
                r.local_number,
                r.local_id,
                r.author
            )
        },
    )
}

fn timestamp(v: &Value) -> Result<i64> {
    if v.is_null() {
        return Ok(0);
    }
    Ok(
        chrono::DateTime::parse_from_rfc3339(v.as_str().context("时间应为 RFC 3339 字符串")?)?
            .timestamp(),
    )
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_owned()
}
fn github_record(group: &str, v: &Value, source: &str) -> Result<HistoryRecord> {
    let mut r = HistoryRecord {
        external_id: v["id"].as_u64().context("缺少 GitHub ID")?.to_string(),
        author: v["user"]["login"].as_str().unwrap_or("ghost").to_owned(),
        author_id: v["user"]["id"]
            .as_u64()
            .map(|id| id.to_string())
            .unwrap_or_default(),
        created: timestamp(&v["created_at"])?,
        updated: timestamp(&v["updated_at"])?,
        body: text(&v["body"]),
        ..Default::default()
    };
    match group {
        "labels" | "milestones" => {
            let label = group == "labels";
            r.kind = if label { "label" } else { "milestone" }.into();
            r.title = text(&v[if label { "name" } else { "title" }]);
            r.body = text(&v["description"]);
            r.color = text(&v["color"]);
            r.state = text(&v["state"]);
            r.author = text(&v["creator"]["login"]);
            r.author_id = v["creator"]["id"]
                .as_u64()
                .map(|id| id.to_string())
                .unwrap_or_default();
        }
        "issues" | "pulls" => {
            let mr = group == "pulls";
            r.kind = if mr { "mr" } else { "issue" }.into();
            r.number = v["number"].as_i64().context("缺少工作项编号")?;
            r.title = text(&v["title"]);
            r.state = text(&v["state"]);
            r.milestone = text(&v["milestone"]["title"]);
            if !v["labels"].is_null() {
                for label in v["labels"].as_array().context("labels 应为数组")? {
                    r.labels.push(
                        label
                            .as_str()
                            .or_else(|| label["name"].as_str())
                            .context("缺少标签名")?
                            .to_owned(),
                    );
                }
            }
            if mr {
                r.head = text(&v["head"]["ref"]);
                r.base = text(&v["base"]["ref"]);
                r.draft = v["draft"].as_bool().unwrap_or_default();
                if !v["merged_at"].is_null() || v["merged"] == true {
                    r.state = "merged".into();
                    r.oid = text(&v["merge_commit_sha"]);
                }
            }
        }
        "comments" | "reviews" => {
            let review = group == "reviews";
            let key = if review {
                "pull_request_url"
            } else {
                "issue_url"
            };
            let url = github_url(&v[key])?;
            let collection = if review { "pulls" } else { "issues" };
            let (kind, number) = github_path(&url, source)?
                .trim_end_matches('/')
                .split_once('/')
                .context("缺少父工作项编号")?;
            ensure!(
                kind == collection && number.bytes().all(|b| b.is_ascii_digit()),
                "父工作项 URL 无效"
            );
            r.number = number.parse().context("无法识别父工作项编号")?;
            ensure!(r.number > 0, "父工作项编号必须为正数");
            r.kind = if review { "review" } else { "comment" }.into();
            if review {
                r.created = timestamp(&v["submitted_at"])?;
                r.oid = text(&v["commit_id"]);
                r.verdict = match v["state"].as_str() {
                    Some("APPROVED") => "approve",
                    Some("CHANGES_REQUESTED") => "changes",
                    Some("COMMENTED") => "comment",
                    Some("DISMISSED") => "dismissed",
                    _ => bail!("仅支持已提交的评审"),
                }
                .into();
            }
        }
        _ => bail!("未知数据组"),
    }
    Ok(r)
}

// 只解析 REST 链接中的来源，不发起网络请求。拒绝把其他仓库的同号评论挂到本仓库。
fn github_url(value: &Value) -> Result<http::Uri> {
    value
        .as_str()
        .context("缺少 GitHub REST URL")?
        .parse::<http::Uri>()
        .context("无效的 GitHub REST URL")
}

fn github_path<'a>(url: &'a http::Uri, source: &str) -> Result<&'a str> {
    let host = url.host().context("缺少来源主机")?;
    let host = if host.eq_ignore_ascii_case("api.github.com") {
        "github.com"
    } else {
        host
    };
    let (_, path) = url.path().split_once("/repos/").context("缺少来源仓库")?;
    let mut parts = path.splitn(3, '/');
    let owner = parts.next().context("缺少来源所有者")?;
    let repo = parts.next().context("缺少来源仓库名")?;
    ensure!(
        format!("{host}/{owner}/{repo}").eq_ignore_ascii_case(source),
        "记录与 --source 指定的仓库不符"
    );
    Ok(parts.next().unwrap_or_default())
}

fn github(file: File, source: &str) -> Result<Vec<HistoryRecord>> {
    const MAX: u64 = 64 * 1024 * 1024;
    let mut data = Vec::new();
    file.take(MAX + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 <= MAX,
        "GitHub 文件超过 64 MiB，请分文件导入"
    );
    let doc: Value = serde_json::from_slice(&data)?;
    let groups = [
        "labels",
        "milestones",
        "issues",
        "pulls",
        "comments",
        "reviews",
    ];
    ensure!(
        doc.as_object()
            .is_some_and(|obj| obj.keys().all(|k| groups.contains(&k.as_str()))),
        "需要包含 GitHub REST 数组的对象，请检查字段名"
    );
    let mut records = Vec::new();
    let mut prs = HashSet::new();
    for group in groups {
        if let Some(rows) = doc.get(group) {
            for (index, row) in rows
                .as_array()
                .context("各组必须为数组")?
                .iter()
                .enumerate()
            {
                if !row["url"].is_null() {
                    github_url(&row["url"])
                        .and_then(|url| github_path(&url, source).map(|_| ()))
                        .with_context(|| format!("{group} 第 {} 条", index + 1))?;
                }
                // issues 列表中的 PR 占位对象使用另一种 ID，不能作为真正的 PR 导入。
                if group == "issues" && !row["pull_request"].is_null() {
                    prs.insert(row["number"].as_i64().context("缺少 PR 编号")?);
                    continue;
                }
                let record = github_record(group, row, source)
                    .with_context(|| format!("{group} 第 {} 条", index + 1))?;
                if group == "pulls" {
                    prs.remove(&record.number);
                }
                records.push(record);
            }
        }
    }
    ensure!(
        prs.is_empty(),
        "issues 中的 PR 缺少对应 pulls 数据，请补充后重试"
    );
    Ok(records)
}

fn json_lines(file: File) -> impl Iterator<Item = Result<HistoryRecord>> {
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    let mut index = 0;
    std::iter::from_fn(move || {
        loop {
            line.clear();
            index += 1;
            match reader
                .by_ref()
                .take(1024 * 1024 + 1)
                .read_until(b'\n', &mut line)
            {
                Ok(0) => return None,
                Ok(n) if n > 1024 * 1024 => {
                    return Some(Err(anyhow::anyhow!("第 {index} 行超过 1 MiB")));
                }
                Err(e) => return Some(Err(e.into())),
                Ok(_) => {}
            }
            if !line.iter().all(u8::is_ascii_whitespace) {
                return Some(
                    serde_json::from_slice(&line).with_context(|| format!("第 {index} 行格式错误")),
                );
            }
        }
    })
}

#[derive(Default, Serialize)]
struct Summary {
    imported: i64,
    skipped: i64,
    batches: usize,
}

async fn submit(cx: &mut Client, batch: &mut HistoryBatch, total: &mut Summary) -> Result<()> {
    let request = HistoryBatch {
        records: std::mem::take(&mut batch.records),
        repo: batch.repo.clone(),
        source: batch.source.clone(),
    };
    let result = rpc!(cx, import_history, request);
    total.imported += result.imported;
    total.skipped += result.skipped;
    total.batches += 1;
    Ok(())
}

pub(super) async fn import(cx: &mut Client, args: Import) -> Result<()> {
    let file = File::open(&args.file).context("无法打开历史文件")?;
    let records: Box<dyn Iterator<Item = Result<HistoryRecord>>> = if args.format == "github" {
        Box::new(github(file, &args.source)?.into_iter().map(Ok))
    } else {
        Box::new(json_lines(file))
    };
    let repo = cx.repository(cx.repo(None)?).await?;
    let mut batch = HistoryBatch {
        repo: repo.id,
        source: args.source,
        records: vec![],
    };
    let mut total = Summary::default();
    let mut bytes = batch.encoded_len();
    for row in records {
        let row = row?;
        let size = row.encoded_len() + 6;
        if !batch.records.is_empty() && bytes + size > 1024 * 1024 {
            submit(cx, &mut batch, &mut total).await?;
            bytes = batch.encoded_len();
        }
        bytes += size;
        batch.records.push(row);
        if batch.records.len() == usize::from(args.batch_size) {
            submit(cx, &mut batch, &mut total).await?;
            bytes = batch.encoded_len();
        }
    }
    if !batch.records.is_empty() {
        submit(cx, &mut batch, &mut total).await?;
    }
    ensure!(total.batches > 0, "未找到可导入的记录");
    cx.show(
        &total,
        format!(
            "已导入 {} 条，跳过 {} 条，共 {} 批",
            total.imported, total.skipped, total.batches
        ),
    )
}
