// [INPUT]: 授权仓库、提交和相对路径
// [OUTPUT]: 可达提交解析、通过作者邮箱关联的账号、按请求复用路径规则的目录与代码过滤、提交详情和父提交补丁、代码查询、归档流和文件与引用写入
// [POS]: 只从可达提交读取，创建对象前复核分支规则和预期旧值
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    git::{self, *},
    store::*,
    transport::*,
};
use git2::Repository as Bare;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use tokio::sync::mpsc;
fn valid(s: &str) -> R<()> {
    ensure!(
        s.len() <= 4096
            && !s.contains(['\0', '\n', '\r', '\t'])
            && s.split('/')
                .all(|p| !matches!(p, "" | "." | "..") && !p.eq_ignore_ascii_case(".git")),
        bad("path")
    );
    Ok(())
}

// 每次查询只缓存当前页的匹配和未匹配结果，换邮箱或禁用后下次请求立即生效。
#[derive(Default)]
pub(crate) struct CommitAuthors(HashMap<String, Option<String>>);

impl CommitAuthors {
    pub(crate) fn login(&mut self, db: &Connection, email: &str) -> R<Option<String>> {
        let email = email.trim();
        if email.is_empty() || email.len() > 254 || !email.is_ascii() {
            return Ok(None);
        }
        let key = email.to_ascii_lowercase();
        if let Some(login) = self.0.get(&key) {
            return Ok(login.clone());
        }
        let login = crate::account_email::author_login(db, &key)?;
        self.0.insert(key, login.clone());
        Ok(login)
    }
}

fn commit_details(db: &Connection, dir: &Path, rev: &str) -> R<(Vec<u8>, Option<String>)> {
    let repo = Bare::open_bare(dir)?;
    let commit = repo.find_commit(rev.parse()?).map_err(|_| absent())?;
    let author = commit.author();
    // 超长提交消息或大量父提交不能把 JSON 截成无法解析的半条记录。
    const MAX: usize = 2 * 1024 * 1024;
    ensure!(
        commit.message_bytes().len() <= MAX
            && author.name_bytes().len() <= MAX
            && commit.parent_count() <= MAX / 43,
        full()
    );
    let data = serde_json::to_vec(&serde_json::json!({
        "oid": rev,
        "parents": commit.parent_ids().map(|oid| oid.to_string()).collect::<Vec<_>>(),
        "author": String::from_utf8_lossy(author.name_bytes()),
        "created": author.when().seconds().to_string(),
        "summary": String::from_utf8_lossy(commit.summary_bytes().unwrap_or_default()),
        "message": String::from_utf8_lossy(commit.message_bytes()),
    }))?;
    ensure!(data.len() <= MAX, full());
    let login = crate::account_email::author_login(db, author.email().unwrap_or_default())?;
    Ok((data, login))
}

pub fn read_code(c: &Ctx, x: CodeQuery) -> R<CodeData> {
    let r = c.repo(&x.repo, 1)?;
    let dir = path(c, &r);
    if !x.path.is_empty() {
        valid(&x.path)?;
    }
    if matches!(x.action.as_str(), "commit" | "commit-diff") {
        // 与 log 和 CompareVersions 一致，路径参数不能用来绕过全仓元数据限制。
        ensure!(
            !crate::path_rules::has_rules(c, &r, "read")?,
            blocked("commit details are unavailable while path rules are active")
        );
        ensure!(git::oid(&x.revision), bad("commit oid"));
        if x.action == "commit" {
            ensure!(x.path.is_empty() && x.base.is_empty(), bad("commit query"));
        } else {
            ensure!(x.base.is_empty() || git::oid(&x.base), bad("parent oid"));
        }
    }
    // 规则和团队归属只在本次读事务内复用，后续请求会重新鉴权。
    let rules = match x.action.as_str() {
        "tree" | "log" | "diff" | "search" | "security" => {
            let rules = crate::path_rules::all_applicable(c, &r, "read")?;
            ensure!(
                !x.path.is_empty() || rules.is_empty(),
                blocked("path-restricted access requires a path")
            );
            rules
        }
        _ => Vec::new(),
    };
    let rev = if x.action == "refs" {
        String::new()
    } else {
        resolve(&dir, &x.revision)?
    };
    match x.action.as_str() {
        // 路径规则可以禁止整仓 log。仅解析可达提交，无需读取提交内容或目录。
        "resolve" => {
            ensure!(x.path.is_empty(), bad("resolve does not accept a path"));
            return Ok(CodeData {
                oid: rev,
                repository_id: r.id,
                owner: r.owner,
                ..Default::default()
            });
        }
        "commit" => {
            let (data, login) = commit_details(c.db, &dir, &rev)?;
            return Ok(CodeData {
                data,
                author_logins: login.into_iter().map(|name| (rev.clone(), name)).collect(),
                oid: rev,
                repository_id: r.id,
                owner: r.owner,
                ..Default::default()
            });
        }
        "file" | "blame" => valid(&x.path)?,
        "search" => ensure!(!x.query.is_empty() && x.query.len() < 512, bad("query")),
        "refs" | "log" | "tree" | "security" | "diff" | "commit-diff" => (),
        _ => return Err(bad("code action")),
    }
    let base = match x.action.as_str() {
        "diff" => resolve(&dir, &x.base)?,
        // 由对象层验证是 rev 的直接父提交，避免再做一次全仓可达性遍历。
        "commit-diff" => x.base,
        _ => String::new(),
    };
    match x.action.as_str() {
        "file" | "blame" => crate::path_rules::check(c, &r, &x.path, "read")?,
        "security" if !x.path.is_empty() => crate::path_rules::check_applicable(&rules, &x.path)?,
        "log" => ensure!(
            rules.is_empty(),
            blocked("log is unavailable while path rules are active")
        ),
        _ => (),
    }
    let mut authors = Vec::new();
    let (mut data, truncated) = opengit_git::query_with_authors(
        &dir,
        opengit_git::Query {
            action: &x.action,
            rev: &rev,
            base: &base,
            path: &x.path,
            skip: x.skip.max(0) as usize,
            limit: limit(x.limit) as usize,
            text: &x.query,
        },
        |oid, email| {
            let email = email.trim();
            if !email.is_empty() && email.len() <= 254 && email.is_ascii() {
                authors.push((oid, email.to_owned()));
            }
        },
    )
    .map_err(|_| absent())?;
    if x.action == "tree" {
        data = crate::path_rules::filter_tree(&rules, &x.path, data);
    }
    if matches!(x.action.as_str(), "diff" | "search") {
        data = crate::path_rules::filter_code_output(&rules, &x.action, data);
    }
    let mut author_logins = HashMap::new();
    let mut cache = CommitAuthors::default();
    for (oid, email) in authors {
        if let Some(login) = cache.login(c.db, &email)? {
            author_logins.insert(oid.to_string(), login);
        }
    }
    Ok(CodeData {
        data,
        truncated,
        author_logins,
        oid: rev,
        repository_id: r.id,
        owner: r.owner,
    })
}

const MAX_RAW_BYTES: i64 = 256 * 1024 * 1024;

pub async fn read_raw(
    app: &App,
    req: Request<RawFileQuery>,
) -> Result<Response<Stream<RawChunk>>, Status> {
    let digest = bearer(&req)?;
    let x = req.into_inner();
    let (dir, rev, repo_id, path, lease, max_bytes) = app
        .run(digest.clone(), move |c| {
            c.require("code:read")?;
            let r = c.repo(&x.repo, 1)?;
            valid(&x.path)?;
            ensure!(!x.path.is_empty(), bad("path"));
            crate::path_rules::check(c, &r, &x.path, "read")?;
            let dir = path(c, &r);
            let rev = resolve(&dir, &x.revision)?;
            let max_bytes = if x.max_bytes == 0 {
                MAX_RAW_BYTES
            } else {
                ensure!((1..=MAX_RAW_BYTES).contains(&x.max_bytes), bad("max_bytes"));
                x.max_bytes
            };
            let lease = c.app.ok_or_else(denied)?.upkeep.access(&r.id)?;
            Ok((dir, rev, r.id, x.path, lease, max_bytes))
        })
        .await?;
    let permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    let key = repo_id.clone();
    let app = app.clone();
    Ok(pipe(move |tx| async move {
        let (send, mut read) = mpsc::channel(4);
        let worker = tokio::task::spawn_blocking(move || -> R<()> {
            let _permit = permit;
            let _lease = lease;
            let repo = Bare::open_bare(&dir)?;
            let commit = repo.find_commit(rev.parse()?)?;
            let entry = commit.tree()?.get_path(Path::new(&path))?;
            ensure!(
                entry.kind() == Some(git2::ObjectType::Blob),
                bad("raw file")
            );
            let blob = repo.find_blob(entry.id())?;
            let data = blob.content();
            ensure!((data.len() as i64) <= max_bytes, full());
            let mut hash = Sha256::new();
            hash.update(data);
            let meta = RawFileMeta {
                repo: repo_id,
                revision: rev,
                path: path.clone(),
                size: data.len() as i64,
                sha256: hex::encode(hash.finalize()),
                content_type: "application/octet-stream".into(),
                filename: Path::new(&path)
                    .file_name()
                    .map(|v| v.to_string_lossy().into_owned())
                    .unwrap_or_default(),
            };
            send.blocking_send(RawChunk {
                meta: Some(meta),
                data: Vec::new(),
            })
            .map_err(|_| anyhow::anyhow!("raw stream closed"))?;
            for chunk in data.chunks(65536) {
                send.blocking_send(RawChunk {
                    meta: None,
                    data: chunk.to_vec(),
                })
                .map_err(|_| anyhow::anyhow!("raw stream closed"))?;
            }
            Ok(())
        });
        let mut check = std::time::Instant::now();
        while let Some(chunk) = read.recv().await {
            if check.elapsed().as_secs() >= 1 {
                guard(&app, &digest, &key).await?;
                check = std::time::Instant::now();
            }
            tx.send(Ok(chunk)).await?;
        }
        worker.await??;
        Ok(())
    }))
}
pub fn commit_file(c: &Ctx, x: FileChange) -> R<Commit> {
    commit_files(c, FileBatch { files: vec![x] })
}
pub fn commit_files(c: &Ctx, batch: FileBatch) -> R<Commit> {
    let x = batch.files.first().ok_or_else(|| bad("empty batch"))?;
    ensure!(batch.files.len() <= 256, bad("too many files"));
    let mut paths = std::collections::HashSet::new();
    for file in &batch.files {
        valid(&file.path)?;
        ensure!(
            file.repo == x.repo
                && file.expected == x.expected
                && file.message == x.message
                && file.branch == x.branch
                && paths.insert(&file.path)
                && file.path.split('/').count() <= 128,
            bad("inconsistent batch")
        );
    }
    let r = c.repo(&x.repo, 3)?;
    c.writable(&r.id)?;
    for file in &batch.files {
        crate::path_rules::check(c, &r, &file.path, "write")?;
    }
    let dir = path(c, &r);
    let key = format!("refs/heads/{}", x.branch);
    let old = current_oid(&dir, &key)?;
    let parent = (old != ZERO).then_some(old.as_str());
    ensure!(parent.unwrap_or("") == x.expected, stale());
    crate::policy::allow_edit(c, &r, &key, &old)?;
    ensure!(
        !x.message.trim().is_empty() && x.message.len() < 8192,
        bad("message")
    );
    if batch.files.iter().any(|f| !f.delete) {
        ensure!(
            batch
                .files
                .iter()
                .map(|f| f.content.len() as i64)
                .sum::<i64>()
                <= r.quota - crate::maintenance::usage(c, &r)?,
            full()
        );
    }
    ensure!(
        x.path.split('/').count() <= 128 && !x.message.contains('\0'),
        bad("path or message")
    );
    let oid = opengit_git::commit_files(
        &dir,
        parent,
        batch
            .files
            .iter()
            .map(|f| (f.path.as_str(), (!f.delete).then_some(f.content.as_slice()))),
        &x.message,
        &c.user,
    )
    .map_err(|_| blocked("file change rejected"))?;
    git::update(
        c,
        &r,
        Change {
            key,
            old,
            new: oid.clone(),
        },
        0,
        None,
    )?;
    Ok(Commit { oid })
}
pub fn apply_commit(c: &Ctx, x: CommitAction) -> R<Commit> {
    let r = c.repo(&x.repo, 3)?;
    c.writable(&r.id)?;
    let dir = path(c, &r);
    let key = format!("refs/heads/{}", x.branch);
    let old = exact(&dir, &key)?;
    ensure!(old == x.expected, stale());
    crate::policy::allow_edit(c, &r, &key, &old)?;
    ensure!(git::oid(&x.oid), bad("oid"));
    let source = resolve(&dir, &x.oid)?;
    crate::path_rules::check_revision(c, &r, &Bare::open_bare(&dir)?, &old, &source, "write")?;
    let oid = opengit_git::apply_commit(&dir, &old, &source, x.revert, x.mainline)
        .map_err(|_| blocked("commit cannot be applied"))?;
    ensure!(crate::maintenance::usage(c, &r)? <= r.quota, full());
    git::update(
        c,
        &r,
        Change {
            key,
            old,
            new: oid.clone(),
        },
        0,
        None,
    )?;
    Ok(Commit { oid })
}
pub fn change_ref(c: &Ctx, x: RefChange) -> R<Commit> {
    let r = c.repo(&x.repo, 3)?;
    let dir = path(c, &r);
    let old = if x.expected.is_empty() {
        ZERO.into()
    } else {
        x.expected
    };
    let new = if x.target.is_empty() {
        ensure!(old != ZERO, bad("expected"));
        ZERO.into()
    } else {
        resolve(&dir, &x.target)?
    };
    crate::path_rules::check_revision(c, &r, &Bare::open_bare(&dir)?, &old, &new, "write")?;
    update(
        c,
        &r,
        Change {
            key: x.name,
            old,
            new: new.clone(),
        },
        0,
        None,
    )?;
    Ok(Commit { oid: new })
}
pub async fn archive(
    app: &App,
    req: Request<CodeQuery>,
) -> Result<Response<Stream<Chunk>>, Status> {
    let digest = bearer(&req)?;
    let x = req.into_inner();
    let requested_format = x.format.clone();
    let (dir, rev, key, lease, format) = app
        .run(digest.clone(), move |c| {
            c.require_any(&["archive:read", "code:read"])?;
            ensure!(
                requested_format.is_empty()
                    || requested_format == "tar"
                    || requested_format == "zip",
                bad("archive format")
            );
            let r = c.repo(&x.repo, 1)?;
            ensure!(
                !crate::path_rules::has_rules(c, &r, "read")?,
                blocked("archive is unavailable while path rules are active")
            );
            let dir = path(c, &r);
            let rev = resolve(&dir, &x.revision)?;
            let lease = c.app.ok_or_else(denied)?.upkeep.access(&r.id)?;
            Ok((dir, rev, r.id, lease, requested_format))
        })
        .await?;
    let app = app.clone();
    let permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    Ok(pipe(move |tx| async move {
        let (send, mut read) = mpsc::channel(4);
        let worker = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let _lease = lease;
            opengit_git::archive(&dir, &rev, &format, ArchiveWriter(send))
        });
        let mut check = std::time::Instant::now();
        while let Some(data) = read.recv().await {
            if check.elapsed().as_secs() >= 1 {
                guard(&app, &digest, &key).await?;
                check = std::time::Instant::now();
            }
            tx.send(Ok(Chunk { data, meta: None })).await?;
        }
        worker.await??;
        Ok(())
    }))
}
struct ArchiveWriter(mpsc::Sender<Vec<u8>>);
impl Write for ArchiveWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let n = data.len().min(65536);
        self.0
            .blocking_send(data[..n].to_vec())
            .map_err(|_| std::io::ErrorKind::BrokenPipe)?;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
