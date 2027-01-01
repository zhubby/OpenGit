// [INPUT]: Issue 或评论附件元数据、分块流和绑定目标与在线磁盘预留
// [OUTPUT]: 受文件类、总传输并发和仓库配额限制的不可变附件上传、下载、按评论页查询与原子绑定
// [POS]: 按上传时的策略写入本地 blobs 或 S3，按附件 ID 读取原位置，远端传输在事务外进行
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::{
    object_storage,
    store::*,
    stream_limits::Transfer,
    transport::{Stream, pipe},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn valid_name(name: &str) -> R<()> {
    ensure!(
        !name.is_empty()
            && name.len() <= 255
            && !name.contains(['/', '\\', '\0'])
            && !name.chars().any(char::is_control),
        bad("attachment name")
    );
    Ok(())
}

fn attachment(r: &Row) -> R<IssueAttachment> {
    let number = r.get(2)?;
    let comment = r.get(3)?;
    Ok(IssueAttachment {
        id: r.get(0)?,
        repo: r.get(1)?,
        number,
        comment,
        name: r.get(4)?,
        size: r.get(5)?,
        sha256: r.get(6)?,
        content_type: r.get(7)?,
        author: r.get(8)?,
        created: r.get(9)?,
        bound: number != 0 || comment != 0,
    })
}

fn row(c: &Ctx, id: &str, repo: &str) -> R<IssueAttachment> {
    c.db.query_row(
        "SELECT id,repo,number,comment,name,size,sha256,content_type,author,created
         FROM issue_attachments WHERE id=? AND repo=?",
        params![id, repo],
        attachment,
    )
}

fn list_for(c: &Ctx, repo: &str, number: i64, comment: i64) -> R<IssueAttachments> {
    let r = c.repo(repo, 1)?;
    let attachments = if number == 0 && comment == 0 {
        c.db.rows(
            "SELECT id,repo,number,comment,name,size,sha256,content_type,author,created
             FROM issue_attachments WHERE repo=? AND (number<>0 OR comment<>0) ORDER BY created,id",
            [&r.id],
            attachment,
        )?
    } else {
        c.db.rows(
            "SELECT id,repo,number,comment,name,size,sha256,content_type,author,created
             FROM issue_attachments WHERE repo=? AND number=? AND comment=? ORDER BY created,id",
            params![r.id, number, comment],
            attachment,
        )?
    };
    Ok(IssueAttachments { attachments })
}

pub(crate) fn list_issue_attachments(c: &Ctx, x: ItemKey) -> R<IssueAttachments> {
    list_for(c, &x.repo, x.number, 0)
}

pub(crate) fn bind_issue_attachments(c: &Ctx, x: IssueAttachmentBinding) -> R<IssueAttachments> {
    let r = c.repo(&x.repo, 1)?;
    ensure!(x.number > 0 || x.comment > 0, bad("attachment target"));
    if x.number > 0 {
        let item = crate::issues::load(c, &r.id, x.number)?;
        ensure!(
            item.kind == "issue" || item.kind == "mr",
            bad("work item required")
        );
    } else {
        c.db.query_row(
            "SELECT 1 FROM comments WHERE repo=? AND id=?",
            params![r.id, x.comment],
            |_| Ok(()),
        )?;
    }
    ensure!(x.ids.len() <= 16, bad("too many attachments"));
    for id in &x.ids {
        let a = row(c, id, &r.id)?;
        ensure!(a.author == c.user, denied());
        ensure!(
            a.number == 0 && a.comment == 0 || (a.number == x.number && a.comment == x.comment),
            stale()
        );
        c.db.execute(
            "UPDATE issue_attachments SET number=?,comment=? WHERE repo=? AND id=?",
            params![x.number, x.comment, r.id, id],
        )?;
    }
    list_for(c, &r.id, x.number, x.comment)
}

pub(crate) fn bind_item(c: &Ctx, repo: &str, number: i64, comment: i64, ids: &[String]) -> R<()> {
    if ids.is_empty() {
        return Ok(());
    }
    bind_issue_attachments(
        c,
        IssueAttachmentBinding {
            repo: repo.into(),
            number,
            comment,
            ids: ids.to_vec(),
        },
    )?;
    Ok(())
}

pub(crate) fn replace_issue_attachments(c: &Ctx, repo: &str, number: i64, ids: &[String]) -> R<()> {
    ensure!(number > 0 && ids.len() <= 16, bad("attachment target"));
    let r = c.repo(repo, 1)?;
    let item = crate::issues::load(c, &r.id, number)?;
    ensure!(
        item.kind == "issue" || item.kind == "mr",
        bad("work item required")
    );
    c.db.execute(
        "UPDATE issue_attachments SET number=0,comment=0 WHERE repo=? AND number=? AND comment=0 AND author=?",
        params![r.id, number, c.user],
    )?;
    bind_issue_attachments(
        c,
        IssueAttachmentBinding {
            repo: r.id,
            number,
            comment: 0,
            ids: ids.to_vec(),
        },
    )?;
    Ok(())
}

pub(crate) fn attach_item(c: &Ctx, item: &mut Item) -> R<()> {
    let attachments = list_for(c, &item.repo, item.number, 0)?.attachments;
    item.attachment_ids = attachments.iter().map(|a| a.id.clone()).collect();
    item.attachments = attachments;
    Ok(())
}

pub(crate) fn attach_comment(c: &Ctx, comment: &mut Discussion) -> R<()> {
    let attachments = list_for(c, &comment.repo, comment.number, comment.id)?.attachments;
    comment.attachment_ids = attachments.iter().map(|a| a.id.clone()).collect();
    comment.attachments = attachments;
    Ok(())
}

// 只接收已授权仓库中同一工作项的连续评论页，兼容最新页的倒序读取。
pub(crate) fn attach_comments(
    c: &Ctx,
    repo: &Repository,
    number: i64,
    comments: &mut [Discussion],
) -> R<()> {
    let (Some(first), Some(last)) = (comments.first(), comments.last()) else {
        return Ok(());
    };
    let start = first.id.min(last.id);
    let end = first.id.max(last.id);
    let attachments = c.db.rows(
        "SELECT a.id,a.repo,a.number,a.comment,a.name,a.size,a.sha256,a.content_type,a.author,a.created
         FROM issue_attachments a JOIN comments c ON c.id=a.comment AND c.repo=a.repo AND c.number=a.number
         WHERE a.repo=? AND a.number=? AND a.comment BETWEEN ? AND ?
         ORDER BY a.comment,a.created,a.id",
        params![repo.id, number, start, end],
        attachment,
    )?;
    let mut batches = std::collections::HashMap::<_, Vec<_>>::new();
    for a in attachments {
        batches.entry(a.comment).or_default().push(a);
    }
    for comment in comments {
        ensure!(
            comment.repo == repo.id && comment.number == number,
            Status::data_loss("invalid stored comment")
        );
        comment.attachments = batches.remove(&comment.id).unwrap_or_default();
        comment.attachment_ids = comment.attachments.iter().map(|a| a.id.clone()).collect();
    }
    Ok(())
}

fn insert(c: &Ctx, a: &IssueAttachment) -> R<()> {
    c.db.execute("INSERT INTO issue_attachments(id,repo,number,comment,name,size,sha256,content_type,author,created)
        VALUES(?,?,?,?,?,?,?,?,?,?)", params![a.id,a.repo,a.number,a.comment,a.name,a.size,a.sha256,a.content_type,a.author,a.created])?;
    Ok(())
}

pub async fn upload(
    app: &App,
    req: Request<tonic::Streaming<IssueAttachmentChunk>>,
) -> Result<Response<IssueAttachment>, Status> {
    let digest = bearer(&req)?;
    let _permit = app.stream_limits.transfer(Transfer::File).await?;
    let mut input = req.into_inner();
    let first = tokio::time::timeout(Duration::from_secs(10), input.message())
        .await
        .map_err(|_| Status::deadline_exceeded("upload metadata"))??
        .ok_or_else(|| Status::invalid_argument("attachment metadata"))?;
    let meta = first
        .meta
        .ok_or_else(|| Status::invalid_argument("attachment metadata"))?;
    valid_name(&meta.name).map_err(status)?;
    if !(1..=1024 * 1024 * 1024).contains(&meta.size) {
        return Err(full());
    }
    let repo = meta.repo.clone();
    let size = meta.size;
    let repo = app
        .run(digest.clone(), move |c| {
            c.require("issues:write")?;
            let r = c.repo(&repo, 1)?;
            ensure!(size <= r.quota - crate::maintenance::usage(c, &r)?, full());
            Ok(r.id)
        })
        .await?;
    app.check_space(&app.root, meta.size as u64)
        .map_err(status)?;
    let id_value = id();
    let tmp = tempfile::NamedTempFile::new_in(app.root.join("tmp")).map_err(|_| full())?;
    let mut file = tokio::fs::File::from_std(tmp.reopen().map_err(|_| full())?);
    let mut sha = Sha256::new();
    let mut count = 0_i64;
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(30), input.message())
        .await
        .map_err(|_| Status::deadline_exceeded("upload inactive"))??
    {
        if chunk.meta.is_some() || chunk.data.is_empty() || chunk.data.len() > 65536 {
            return Err(full());
        }
        count = count
            .checked_add(chunk.data.len() as i64)
            .ok_or_else(full)?;
        if count > meta.size {
            return Err(full());
        }
        sha.update(&chunk.data);
        file.write_all(&chunk.data).await.map_err(|_| full())?;
    }
    let sum = hex::encode(sha.finalize());
    if count != meta.size || (!meta.sha256.is_empty() && meta.sha256 != sum) {
        return Err(Status::invalid_argument("size or digest mismatch"));
    }
    file.flush().await.map_err(|_| full())?;
    file.sync_all().await.map_err(|_| full())?;
    drop(file);
    let prepared = app
        .run(digest.clone(), move |c| {
            c.require("issues:write")?;
            let r = c.repo(&repo, 1)?;
            ensure!(r.id == repo, stale());
            ensure!(count <= r.quota - crate::maintenance::usage(c, &r)?, full());
            let a = IssueAttachment {
                id: id_value,
                repo: r.id,
                number: 0,
                comment: 0,
                name: meta.name,
                size: count,
                sha256: sum,
                content_type: if meta.content_type.is_empty() {
                    "application/octet-stream".into()
                } else {
                    meta.content_type
                },
                author: c.user.clone(),
                created: now(),
                bound: false,
            };
            let remote = if let Some((revision, client)) = object_storage::reserve(c, &a.id)? {
                Some((revision, client, tmp))
            } else {
                insert(c, &a)?;
                tmp.persist_noclobber(c.root.join("blobs").join(&a.id))?;
                None
            };
            Ok((a, remote))
        })
        .await?;
    let (attachment, remote) = prepared;
    let Some((revision, client, tmp)) = remote else {
        return Ok(Response::new(attachment));
    };
    let key = attachment.id.clone();
    let result = async {
        client
            .put(&key, tmp.path(), count as u64)
            .await
            .map_err(status)?;
        app.run(digest, move |c| {
            c.require("issues:write")?;
            let r = c.repo(&attachment.repo, 1)?;
            ensure!(
                r.id == attachment.repo && c.user == attachment.author,
                stale()
            );
            ensure!(count <= r.quota - crate::maintenance::usage(c, &r)?, full());
            object_storage::finish(c, &attachment.id, revision)?;
            insert(c, &attachment)?;
            Ok(attachment)
        })
        .await
    }
    .await;
    if result.is_err() {
        object_storage::discard(app, &client, &key).await;
    }
    result.map(Response::new)
}

pub async fn download(
    app: &App,
    req: Request<IssueAttachmentKey>,
) -> Result<Response<Stream<Chunk>>, Status> {
    let digest = bearer(&req).unwrap_or_default();
    let permit = app.stream_limits.transfer(Transfer::File).await?;
    let key = req.into_inner();
    let (a, storage) = app
        .execute(digest, true, move |c| {
            c.require("issues:read")?;
            let r = c.repo(&key.repo, 1)?;
            let a = row(c, &key.id, &r.id)?;
            ensure!(a.bound, absent());
            let storage = object_storage::reader(c, &a.id)?;
            Ok((a, storage))
        })
        .await?;
    let path = app.root.join("blobs").join(&a.id);
    let app = app.clone();
    Ok(pipe(move |tx| async move {
        let _permit = permit;
        let mut file: Box<dyn tokio::io::AsyncRead + Unpin + Send> = match storage {
            Some(client) => Box::new(client.get(&a.id, a.size as u64).await.map_err(status)?),
            None => Box::new(
                tokio::fs::File::open(path)
                    .await
                    .map_err(|_| Status::data_loss("missing attachment"))?,
            ),
        };
        let mut buf = vec![0u8; 65536];
        let mut sha = Sha256::new();
        let mut count = 0_i64;
        loop {
            let n = file
                .read(&mut buf)
                .await
                .map_err(|error| Status::internal(error.to_string()))?;
            if n == 0 {
                break;
            }
            count += n as i64;
            sha.update(&buf[..n]);
            tx.send(Ok(Chunk {
                meta: None,
                data: buf[..n].to_vec(),
            }))
            .await
            .map_err(|_| Status::cancelled("download cancelled"))?;
        }
        ensure!(
            count == a.size && hex::encode(sha.finalize()) == a.sha256,
            Status::data_loss("checksum")
        );
        let _ = app;
        Ok(())
    }))
}
