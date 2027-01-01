// [INPUT]: 完整实例管理员、版本化磁盘目录或 S3 目标、只写访问凭据
// [OUTPUT]: 脱敏设置、事务外探测、资源文件写入策略和历史目标保护
// [POS]: settings 记录配置与资源位置，凭据按目标绑定到独立卷密钥，快照将外置资源转为本地文件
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
#[path = "resource_disk.rs"]
mod disk;
#[path = "resource_files.rs"]
mod resources;
pub(crate) use resources::{Resource, publish, share_lfs, source};

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Saved {
    revision: u64,
    enabled: bool,
    target: Target,
    sealed: String,
    #[serde(default)]
    local_path: String,
}

fn load(db: &Connection) -> R<Saved> {
    match setting(db, KEY).optional()? {
        Some(raw) => Ok(decode(&raw)?),
        None => Ok(Saved::default()),
    }
}

fn counts(db: &Connection) -> R<(u64, u64)> {
    let (attachments, all): (i64, i64) = db.query_row(
        "SELECT count(CASE WHEN key LIKE 's3-attachment/%' OR key LIKE 'resource-s3/issue-attachments/%' THEN 1 END), count(*)
         FROM settings WHERE key LIKE 's3-attachment/%' OR key LIKE 'resource-s3/%'",
        [], |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok((attachments.try_into()?, all.try_into()?))
}

impl Saved {
    fn view(self, db: &Connection) -> R<ObjectStorageSettings> {
        let (remote_attachments, remote_resources) = counts(db)?;
        Ok(ObjectStorageSettings {
            revision: self.revision,
            enabled: self.enabled,
            endpoint: self.target.endpoint,
            region: self.target.region,
            bucket: self.target.bucket,
            prefix: self.target.prefix,
            path_style: self.target.path_style,
            has_credentials: !self.sealed.is_empty(),
            remote_attachments,
            remote_resources,
            local_path: self.local_path,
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
        old == new || counts(db)?.1 == 0,
        blocked("existing resources require the original storage target")
    );
    Ok(())
}

fn prepare(c: &Ctx, patch: &mut ObjectStoragePatch) -> R<Storage> {
    admin(c)?;
    let saved = load(c.db)?;
    ensure!(patch.revision == saved.revision, stale());
    ensure!(patch.local_path.is_empty(), bad("unexpected local path"));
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
        // 探测期间可能刚好有第一个远端资源提交。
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
        saved.local_path = patch.local_path;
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
) -> Result<(String, ObjectStoragePatch), Status> {
    app.peer(&req)?;
    let token = bearer(&req)?;
    if req.metadata().contains_key("idempotency-key") {
        return Err(Status::invalid_argument("unsupported idempotency key"));
    }
    let mut patch = req.into_inner();
    if patch.enabled {
        let (client, normalized) = app
            .execute(token.clone(), true, move |c| {
                Ok((prepare(c, &mut patch)?, patch))
            })
            .await?;
        client.probe().await.map_err(status)?;
        patch = normalized;
    } else {
        patch = app
            .execute(token.clone(), true, move |c| {
                admin(c)?;
                ensure!(load(c.db)?.revision == patch.revision, stale());
                ensure!(
                    patch
                        == ObjectStoragePatch {
                            revision: patch.revision,
                            local_path: patch.local_path.clone(),
                            ..Default::default()
                        },
                    bad("unexpected storage fields")
                );
                Ok(patch)
            })
            .await?;
        let root = app.root.clone();
        patch = tokio::task::spawn_blocking(move || {
            disk::probe(&root, &patch.local_path)?;
            R::Ok(patch)
        })
        .await
        .map_err(|_| Status::internal("disk probe aborted"))?
        .map_err(status)?;
    }
    Ok((token, patch))
}

pub(crate) async fn test(
    app: &App,
    req: Request<ObjectStoragePatch>,
) -> Result<Response<Empty>, Status> {
    let (token, patch) = checked(app, req).await?;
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
    let (token, patch) = checked(app, req).await?;
    app.run(token, move |c| apply(c, patch))
        .await
        .map(Response::new)
}
