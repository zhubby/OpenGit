// [INPUT]: 完整实例管理员、版本化 S3 目标、只写访问凭据和附件 ID
// [OUTPUT]: 脱敏设置、事务外探测、可切回本地的上传策略和按原位置读取的附件
// [POS]: settings 记录配置与附件位置，凭据按目标绑定到独立卷密钥，快照将远端对象转为本地文件
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    instance_secrets::Keys,
    s3::{Storage, Target},
    store::*,
};

#[path = "object_storage_files.rs"]
mod files;
pub(crate) use files::{batch, collect, localize, retire};

const KEY: &str = "object-storage";
const PREFIX: &str = "s3-attachment/";

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Saved {
    revision: u64,
    enabled: bool,
    target: Target,
    sealed: String,
}

fn load(db: &Connection) -> R<Saved> {
    match setting(db, KEY).optional()? {
        Some(raw) => Ok(decode(&raw)?),
        None => Ok(Saved::default()),
    }
}

fn count(db: &Connection) -> R<u64> {
    let n: i64 = db.query_row(
        "SELECT count(*) FROM settings WHERE key LIKE 's3-attachment/%'",
        [],
        |r| r.get(0),
    )?;
    Ok(n.try_into()?)
}

impl Saved {
    fn view(self, db: &Connection) -> R<ObjectStorageSettings> {
        Ok(ObjectStorageSettings {
            revision: self.revision,
            enabled: self.enabled,
            endpoint: self.target.endpoint,
            region: self.target.region,
            bucket: self.target.bucket,
            prefix: self.target.prefix,
            path_style: self.target.path_style,
            has_credentials: !self.sealed.is_empty(),
            remote_attachments: count(db)?,
        })
    }

    fn storage(&self, root: &Path) -> R<Storage> {
        ensure!(
            !self.sealed.is_empty(),
            blocked("object storage credentials missing")
        );
        let plain = Keys::ObjectStorage.open(root, encode(&self.target)?, &self.sealed)?;
        let (key, secret): (String, String) = serde_json::from_slice(&plain)
            .map_err(|_| blocked("invalid object storage credentials"))?;
        Storage::new(self.target.clone(), key, secret)
    }
}

fn admin(c: &Ctx) -> R<()> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    Ok(())
}

pub(crate) fn get_object_storage_settings(c: &Ctx, _: Empty) -> R<ObjectStorageSettings> {
    admin(c)?;
    load(c.db)?.view(c.db)
}

fn check_target(db: &Connection, old: &Target, new: &Target) -> R<()> {
    ensure!(
        old == new || count(db)? == 0,
        blocked("existing attachments require the original storage target")
    );
    Ok(())
}

fn prepare(c: &Ctx, patch: &mut ObjectStoragePatch) -> R<Storage> {
    admin(c)?;
    let saved = load(c.db)?;
    ensure!(patch.revision == saved.revision, stale());
    let mut target = Target {
        endpoint: patch.endpoint.clone(),
        region: patch.region.clone(),
        bucket: patch.bucket.clone(),
        prefix: patch.prefix.clone(),
        path_style: patch.path_style,
    };
    target.validate()?;
    patch.endpoint.clone_from(&target.endpoint);
    check_target(c.db, &saved.target, &target)?;
    if patch.access_key_id.is_empty() && patch.secret_access_key.is_empty() {
        ensure!(
            saved.target == target,
            bad("credentials required for new target")
        );
        return saved.storage(c.root);
    }
    Storage::new(
        target,
        patch.access_key_id.clone(),
        patch.secret_access_key.clone(),
    )
}

fn apply(c: &Ctx, patch: ObjectStoragePatch) -> R<ObjectStorageSettings> {
    admin(c)?;
    let mut saved = load(c.db)?;
    ensure!(saved.revision == patch.revision, stale());
    if patch.enabled {
        let target = Target {
            endpoint: patch.endpoint,
            region: patch.region,
            bucket: patch.bucket,
            prefix: patch.prefix,
            path_style: patch.path_style,
        };
        // 探测期间可能刚好有第一个远端附件提交。
        check_target(c.db, &saved.target, &target)?;
        if !patch.access_key_id.is_empty() {
            saved.sealed = Keys::ObjectStorage.seal(
                c.root,
                encode(&target)?,
                serde_json::to_vec(&(patch.access_key_id, patch.secret_access_key))?,
            )?;
        }
        saved.target = target;
    } else {
        ensure!(
            patch
                == ObjectStoragePatch {
                    revision: patch.revision,
                    ..Default::default()
                },
            bad("unexpected storage fields")
        );
    }
    saved.enabled = patch.enabled;
    saved.revision = saved.revision.checked_add(1).ok_or_else(stale)?;
    c.check_space(0)?;
    c.db.execute(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![KEY, encode(&saved)?],
    )?;
    c.access_log(
        if saved.enabled {
            "object_storage.enabled"
        } else {
            "object_storage.disabled"
        },
        "",
    )?;
    saved.view(c.db)
}

async fn checked(
    app: &App,
    req: Request<ObjectStoragePatch>,
    test: bool,
) -> Result<(String, ObjectStoragePatch), Status> {
    app.peer(&req)?;
    let token = bearer(&req)?;
    if req.metadata().contains_key("idempotency-key") {
        return Err(Status::invalid_argument("unsupported idempotency key"));
    }
    let mut patch = req.into_inner();
    if patch.enabled || test {
        let (client, normalized) = app
            .execute(token.clone(), true, move |c| {
                ensure!(patch.enabled, bad("missing storage target"));
                Ok((prepare(c, &mut patch)?, patch))
            })
            .await?;
        client.probe().await.map_err(status)?;
        patch = normalized;
    }
    Ok((token, patch))
}

pub(crate) async fn test(
    app: &App,
    req: Request<ObjectStoragePatch>,
) -> Result<Response<Empty>, Status> {
    let (token, patch) = checked(app, req, true).await?;
    app.run(token, move |c| {
        admin(c)?;
        ensure!(load(c.db)?.revision == patch.revision, stale());
        c.access_log("object_storage.tested", "")?;
        Ok(Empty {})
    })
    .await
    .map(Response::new)
}

pub(crate) async fn update(
    app: &App,
    req: Request<ObjectStoragePatch>,
) -> Result<Response<ObjectStorageSettings>, Status> {
    let (token, patch) = checked(app, req, false).await?;
    app.run(token, move |c| apply(c, patch))
        .await
        .map(Response::new)
}

// 先登记意图，网络请求无需持有事务锁。未提交或已清除的附件由停服 gc 精确回收。
pub(crate) fn reserve(c: &Ctx, id: &str) -> R<Option<(u64, Storage)>> {
    let saved = load(c.db)?;
    if !saved.enabled {
        return Ok(None);
    }
    let client = saved.storage(c.root)?;
    c.db.execute(
        "INSERT INTO settings(key,value) VALUES(?,'pending')",
        [&format!("{PREFIX}{id}")],
    )?;
    Ok(Some((saved.revision, client)))
}

pub(crate) fn finish(c: &Ctx, id: &str, revision: u64) -> R<()> {
    let saved = load(c.db)?;
    ensure!(saved.enabled && saved.revision == revision, stale());
    ensure!(
        c.db.execute(
            "UPDATE settings SET value='stored' WHERE key=? AND value='pending'",
            [&format!("{PREFIX}{id}")]
        )? == 1,
        stale()
    );
    Ok(())
}

pub(crate) fn reader(c: &Ctx, id: &str) -> R<Option<Storage>> {
    match setting(c.db, &format!("{PREFIX}{id}"))
        .optional()?
        .as_deref()
    {
        None | Some("retired") => Ok(None),
        Some("stored") => Ok(Some(load(c.db)?.storage(c.root)?)),
        _ => Err(blocked("invalid object storage reference")),
    }
}

// 提交结果不明时先读回意图。只有仍未登记的随机 ID 可以清理，失败留待停服 gc。
pub(crate) async fn discard(app: &App, client: &Storage, id: &str) {
    let root = app.root.clone();
    let key = format!("{PREFIX}{id}");
    let probe = key.clone();
    let pending = tokio::task::spawn_blocking(move || -> R<bool> {
        Ok(setting(&connect(&root)?, &probe)?.as_str() == "pending")
    })
    .await;
    if !matches!(pending, Ok(Ok(true))) || client.delete(id).await.is_err() {
        return;
    }
    let root = app.root.clone();
    let _ = tokio::task::spawn_blocking(move || -> R<()> {
        let mut db = connect(&root)?;
        let tx = db.transaction()?;
        tx.execute(
            "DELETE FROM settings WHERE key=? AND value='pending'",
            [&key],
        )?;
        tx.commit()
    })
    .await;
}
