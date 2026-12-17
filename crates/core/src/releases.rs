// [INPUT]: 发布元数据、标签、不可变附件与校验摘要
// [OUTPUT]: 版本生命周期、流式上传和下载
// [POS]: 仅草稿允许附件增删，读取标签失败则停止发布
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{git, store::*, transport::*};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
fn load(c: &Ctx, r: &Repository, tag: &str) -> R<Release> {
    let x: Release = decode(&c.db.query_row(
        "SELECT body FROM releases WHERE repo=? AND tag=?",
        params![r.id, tag],
        |row| row.get::<_, String>(0),
    )?)?;
    ensure!(!x.draft || r.role >= 4, absent());
    Ok(x)
}
fn save(c: &Ctx, mut x: Release, create: bool) -> R<Release> {
    let r = c.repo(&x.repo, 4)?;
    c.writable(&r.id)?;
    x.repo = r.id.clone();
    let key = format!("refs/tags/{}", x.tag);
    git::reference(&key)?;
    if create {
        ensure!(
            !c.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM releases WHERE repo=? AND tag=?)",
                params![r.id, x.tag],
                |row| row.get::<_, bool>(0)
            )?,
            Status::already_exists("tag")
        );
        x.author = c.user.clone();
        x.created = now();
        x.published = 0;
        x.version = 0;
        x.oid.clear();
    } else {
        let old = load(c, &r, &x.tag)?;
        ensure!(old.version == x.version, stale());
        ensure!(old.draft || !x.draft, blocked("published"));
        x.author = old.author;
        x.created = old.created;
        x.published = old.published;
        x.oid = old.oid;
        if x.published > 0 {
            x.target = old.target;
        }
    }
    if !x.draft && x.published == 0 {
        let dir = git::path(c, &r);
        if git::current_oid(&dir, &key)? != git::ZERO {
            x.oid = git::resolve(&dir, &key)?;
            if !x.target.is_empty() {
                ensure!(
                    git::resolve(&dir, &x.target)? == x.oid,
                    blocked("release target differs from tag")
                );
            }
        } else {
            x.oid = git::resolve(&dir, &x.target)?;
            git::update(
                c,
                &r,
                git::Change {
                    key,
                    old: git::ZERO.into(),
                    new: x.oid.clone(),
                },
                0,
                None,
            )?;
        }
        x.published = now();
    }
    x.version += 1;
    c.db.execute(
        "INSERT INTO releases(repo,tag,body) VALUES(?,?,?) ON CONFLICT(repo,tag) DO UPDATE SET body=excluded.body",
        params![x.repo, x.tag, encode(&x)?],
    )?;
    if !x.draft {
        c.event(&x.repo, "release", &x.tag, 0)?;
    }
    Ok(x)
}
pub fn create_release(c: &Ctx, x: Release) -> R<Release> {
    save(c, x, true)
}
pub fn update_release(c: &Ctx, x: Release) -> R<Release> {
    save(c, x, false)
}
pub fn get_release(c: &Ctx, x: ReleaseKey) -> R<Release> {
    let r = c.repo(&x.repo, 1)?;
    if x.tag.is_empty() {
        return list_releases(c, Repo { repo: r.id })?
            .releases
            .into_iter()
            .find(|v| !v.prerelease && !v.draft)
            .ok_or_else(absent);
    }
    load(c, &r, &x.tag)
}
pub fn list_releases(c: &Ctx, x: Repo) -> R<Releases> {
    let r = c.repo(&x.repo, 1)?;
    Ok(Releases {
        releases: jsons(
            c.db,
            c.db.dialect("SELECT body FROM releases WHERE repo=? AND (? OR NOT json_extract(body,'$.draft')) ORDER BY json_extract(body,'$.published') DESC,rowid DESC","SELECT body FROM releases WHERE repo=? AND (? OR NOT (body::jsonb->>'draft')::boolean) ORDER BY (body::jsonb->>'published')::bigint DESC,rowid DESC"),
            params![r.id, r.role >= 4],
        )?,
    })
}
pub fn delete_release(c: &Ctx, x: ReleaseKey) -> R<Empty> {
    let r = c.repo(&x.repo, 4)?;
    let old = load(c, &r, &x.tag)?;
    c.db.execute(
        "DELETE FROM releases WHERE repo=? AND tag=?",
        params![r.id, x.tag],
    )?;
    if !old.draft {
        c.event(&r.id, "release.removed", &x.tag, 0)?;
    }
    Ok(Empty {})
}
pub fn list_assets(c: &Ctx, x: ReleaseKey) -> R<Assets> {
    let r = c.repo(&x.repo, 1)?;
    load(c, &r, &x.tag)?;
    Ok(Assets {
        assets: jsons(
            c.db,
            "SELECT body FROM assets WHERE repo=? AND tag=? ORDER BY name",
            params![r.id, x.tag],
        )?,
    })
}
pub fn delete_asset(c: &Ctx, x: AssetKey) -> R<Empty> {
    let r = c.repo(&x.repo, 4)?;
    ensure!(load(c, &r, &x.tag)?.draft, blocked("immutable"));
    ensure!(
        c.db.execute(
            "DELETE FROM assets WHERE repo=? AND tag=? AND name=?",
            params![r.id, x.tag, x.name]
        )? == 1,
        absent()
    );
    Ok(Empty {})
}
fn allowed(c: &Ctx, x: &Asset) -> R<String> {
    let r = c.repo(&x.repo, 4)?;
    ensure!(load(c, &r, &x.tag)?.draft, blocked("immutable"));
    ensure!(
        x.size >= 0 && x.size <= r.quota - crate::maintenance::usage(c, &r)?,
        full()
    );
    ensure!(
        !x.name.is_empty() && !x.name.contains(['/', '\\', '\0']) && x.name.len() < 256,
        bad("asset name")
    );
    Ok(r.id)
}
pub async fn upload(
    app: &App,
    req: Request<tonic::Streaming<Chunk>>,
) -> Result<Response<Asset>, Status> {
    let digest = bearer(&req)?;
    app.run(digest.clone(), |c| {
        c.require("releases:write")?;
        ensure!(c.cap >= 4, denied());
        Ok(())
    })
    .await?;
    let _permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    let mut input = req.into_inner();
    let mut x = tokio::time::timeout(Duration::from_secs(10), input.message())
        .await
        .map_err(|_| Status::deadline_exceeded("upload metadata"))??
        .filter(|f| f.data.is_empty())
        .and_then(|f| f.meta)
        .ok_or_else(|| Status::invalid_argument("metadata first"))?;
    crate::security::space(&app.root, x.size.max(0) as u64).map_err(status)?;
    let check = x.clone();
    x.repo = app.run(digest.clone(), move |c| allowed(c, &check)).await?;
    x.id = id();
    let tmp = tempfile::NamedTempFile::new_in(app.root.join("tmp")).map_err(|_| full())?;
    let mut file = tokio::fs::File::from_std(tmp.reopen().map_err(|_| full())?);
    let mut sha = Sha256::new();
    let mut count = 0;
    let mut checked = std::time::Instant::now();
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(30), input.message())
        .await
        .map_err(|_| Status::deadline_exceeded("upload inactive"))??
    {
        if checked.elapsed().as_secs() >= 2 {
            let key = x.repo.clone();
            app.run(digest.clone(), move |c| c.repo(&key, 4)).await?;
            checked = std::time::Instant::now();
        }
        if chunk.meta.is_some() || !(1..=65536).contains(&chunk.data.len()) {
            return Err(full());
        }
        let len = i64::try_from(chunk.data.len()).map_err(|_| full())?;
        if len > x.size - count {
            return Err(full());
        }
        count += len;
        sha.update(&chunk.data);
        file.write_all(&chunk.data).await.map_err(|_| full())?;
    }
    let sum = hex::encode(sha.finalize());
    if count != x.size || (!x.sha256.is_empty() && x.sha256 != sum) {
        return Err(Status::invalid_argument("size or digest mismatch"));
    }
    x.sha256 = sum;
    file.flush().await.map_err(|_| full())?;
    file.sync_all().await.map_err(|_| full())?;
    app.run(digest, move |c| {
        allowed(c, &x)?;
        c.db.execute(
            "INSERT INTO assets(id,repo,tag,name,body) VALUES(?,?,?,?,?)",
            params![x.id, x.repo, x.tag, x.name, encode(&x)?],
        )?;
        tmp.persist_noclobber(c.root.join("blobs").join(&x.id))?;
        Ok(x)
    })
    .await
    .map(Response::new)
}
pub async fn download(
    app: &App,
    req: Request<AssetKey>,
) -> Result<Response<Stream<Chunk>>, Status> {
    let permit = app
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| full())?;
    let digest = bearer(&req)?;
    let x = req.into_inner();
    let a: Asset = app
        .run(digest.clone(), move |c| {
            c.require("releases:read")?;
            let r = c.repo(&x.repo, 1)?;
            load(c, &r, &x.tag)?;
            Ok(decode(&c.db.query_row(
                "SELECT body FROM assets WHERE repo=? AND tag=? AND name=?",
                params![r.id, x.tag, x.name],
                |row| row.get::<_, String>(0),
            )?)?)
        })
        .await?;
    let app = app.clone();
    Ok(pipe(move |tx| async move {
        let _permit = permit;
        let mut file = tokio::fs::File::open(app.root.join("blobs").join(&a.id)).await?;
        let mut buf = vec![0; 65536];
        let mut check = std::time::Instant::now();
        let mut sha = Sha256::new();
        loop {
            let n = file.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            if check.elapsed().as_secs() >= 1 {
                let key = a.clone();
                app.run(digest.clone(), move |c| {
                    let r = c.repo(&key.repo, 1)?;
                    load(c, &r, &key.tag)?;
                    Ok(())
                })
                .await?;
                check = std::time::Instant::now();
            }
            sha.update(&buf[..n]);
            tx.send(Ok(Chunk {
                meta: None,
                data: buf[..n].to_vec(),
            }))
            .await?;
        }
        ensure!(
            hex::encode(sha.finalize()) == a.sha256,
            Status::data_loss("checksum")
        );
        Ok(())
    }))
}
