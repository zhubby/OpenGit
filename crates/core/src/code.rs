// [INPUT]: 授权仓库、提交和相对路径
// [OUTPUT]: 可达提交解析、附带仓库身份的代码查询、维护期间受保护的归档流和文件与引用写入
// [POS]: 只从可达提交读取，创建对象前复核分支规则和预期旧值
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    git::{self, *},
    store::*,
    transport::*,
};
use git2::Repository as Bare;
use std::io::Write;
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
pub fn read_code(c: &Ctx, x: CodeQuery) -> R<CodeData> {
    let r = c.repo(&x.repo, 1)?;
    let dir = path(c, &r);
    if !x.path.is_empty() {
        valid(&x.path)?;
    }
    if matches!(
        x.action.as_str(),
        "tree" | "log" | "diff" | "search" | "security"
    ) {
        crate::path_rules::guard_scope(c, &r, &x.path, "read")?;
    }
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
        "file" | "blame" => valid(&x.path)?,
        "search" => ensure!(!x.query.is_empty() && x.query.len() < 512, bad("query")),
        "refs" | "log" | "tree" | "security" | "diff" => (),
        _ => return Err(bad("code action")),
    }
    let base = if x.action == "diff" {
        resolve(&dir, &x.base)?
    } else {
        String::new()
    };
    if matches!(x.action.as_str(), "file" | "blame" | "security") && !x.path.is_empty() {
        crate::path_rules::check(c, &r, &x.path, "read")?;
    }
    let (mut data, truncated) = opengit_git::query(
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
    )
    .map_err(|_| absent())?;
    if x.action == "tree" {
        data = crate::path_rules::filter_tree(c, &r, &x.path, data)?;
    }
    if matches!(x.action.as_str(), "log" | "diff" | "search") {
        // These responses can contain paths beyond the requested prefix. Filter
        // every path-bearing line before returning it to a path-restricted user.
        data = crate::path_rules::filter_code_output(c, &r, &x.path, x.action.as_str(), data)?;
    }
    Ok(CodeData {
        data,
        truncated,
        oid: rev,
        repository_id: r.id,
        owner: r.owner,
    })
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
    let (dir, rev, key, lease) = app
        .run(digest.clone(), move |c| {
            c.require("code:read")?;
            let r = c.repo(&x.repo, 1)?;
            ensure!(
                !crate::path_rules::has_rules(c, &r, "read")?,
                blocked("archive is unavailable while path rules are active")
            );
            let dir = path(c, &r);
            let rev = resolve(&dir, &x.revision)?;
            let lease = c.app.ok_or_else(denied)?.upkeep.access(&r.id)?;
            Ok((dir, rev, r.id, lease))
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
            opengit_git::archive(&dir, &rev, ArchiveWriter(send))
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
