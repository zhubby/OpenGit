// [INPUT]: 事务内确定的资源位置、校验摘要与源卷凭据，或停服独占的实例
// [OUTPUT]: 事务外逐块校验、便携备份的本地副本与清单、按登记精确回收的外置资源
// [POS]: 在线巡检、备份与停服维护共用，不枚举桶、不从备份恢复远端配置
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{Resource, Storage, load, resources::Location};
use crate::store::*;
use std::{collections::BTreeMap, io::Write};
use tokio::io::AsyncReadExt;

type Manifest = BTreeMap<PathBuf, String>;

#[derive(PartialEq)]
struct Object {
    location: Location,
    path: PathBuf,
    size: i64,
    sha256: String,
}

pub(crate) struct Batch {
    storage: Option<Storage>,
    objects: Vec<Object>,
}

fn objects(db: &Connection, repo: &str) -> R<Vec<Object>> {
    // 只有存在业务归属的资源进入快照。引用缺失物理登记时必须报错。
    let mut result = Vec::new();
    let mut push =
        |resource: Resource, size: i64, sha256: String, key: String, value: String| -> R<()> {
            let location = Location::parse(key, &value)?;
            location.validate(&resource)?;
            result.push(Object {
                location,
                path: resource.relative()?,
                size,
                sha256,
            });
            Ok(())
        };
    for (id, size, sha, key, val) in db.rows(
        "SELECT a.id,a.size,a.sha256,s.key,s.value FROM issue_attachments a
        JOIN settings s ON s.key='s3-attachment/' || a.id AND s.value='stored'
        WHERE (?1='' OR a.repo=?1) ORDER BY a.id",
        [&repo],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )? {
        push(Resource::Issue(id), size, sha, key, val)?;
    }
    for (id, size, sha, key, val) in db.rows(
        "SELECT a.id,a.size,a.sha256,s.value,p.value FROM issue_attachments a
        JOIN settings s ON s.key='resource-ref/issue-attachments/' || a.id
        LEFT JOIN settings p ON p.key=s.value WHERE (?1='' OR a.repo=?1) ORDER BY a.id",
        [&repo],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )? {
        push(Resource::Issue(id), size, sha, key, val)?;
    }
    for (id, body, key, val) in db.rows(
        "SELECT a.id,a.body,s.value,p.value FROM assets a
        JOIN settings s ON s.key='resource-ref/release-assets/' || a.id
        LEFT JOIN settings p ON p.key=s.value WHERE (?1='' OR a.repo=?1) ORDER BY a.id",
        [&repo],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get(2)?,
                r.get(3)?,
            ))
        },
    )? {
        let asset: Asset = decode(&body)?;
        ensure!(asset.id == id, blocked("asset identity mismatch"));
        push(Resource::Asset(id), asset.size, asset.sha256, key, val)?;
    }
    for (repo, oid, size, key, val) in db.rows(
        "SELECT a.repo,a.oid,a.size,s.value,p.value FROM lfs_objects a
        JOIN settings s ON s.key='resource-ref/lfs/' || a.repo || '/' || a.oid
        LEFT JOIN settings p ON p.key=s.value WHERE (?1='' OR a.repo=?1) ORDER BY a.repo,a.oid",
        [&repo],
        |r| {
            Ok((
                r.get(0)?,
                r.get::<_, String>(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
            ))
        },
    )? {
        push(Resource::Lfs(repo, oid.clone()), size, oid, key, val)?;
    }
    Ok(result)
}

pub(crate) fn batch(root: &Path, db: &Connection, repo: &str) -> R<Batch> {
    let objects = objects(db, repo)?;
    let storage = if objects.iter().all(|o| o.location.base.is_some()) {
        None
    } else {
        Some(load(db)?.storage(root)?)
    };
    Ok(Batch { storage, objects })
}

impl Batch {
    pub(crate) fn is_empty(&self) -> bool {
        self.objects.is_empty()
    }

    pub(crate) fn bytes(&self) -> R<u64> {
        self.objects.iter().try_fold(0u64, |sum, item| {
            Ok(sum.checked_add(item.size.try_into()?).ok_or_else(full)?)
        })
    }

    pub(crate) fn unchanged(&self, db: &Connection, repo: &str) -> R<()> {
        ensure!(self.objects == objects(db, repo)?, stale());
        Ok(())
    }

    // 仅在停服命令或 spawn_blocking 内调用。没有外置资源时不启动运行时。
    pub(crate) fn run(&self, dest: Option<(&Path, &mut Manifest)>) -> R<()> {
        if self.is_empty() {
            return Ok(());
        }
        runtime()?.block_on(self.read(dest))
    }

    pub(crate) async fn read(&self, mut dest: Option<(&Path, &mut Manifest)>) -> R<()> {
        let mut buf = vec![0; 65536];
        for object in &self.objects {
            let size = u64::try_from(object.size)?;
            let mut reader = object.location.read(self.storage.as_ref(), size).await?;
            let path = object.path.clone();
            let mut output = if let Some((dir, _)) = &dest {
                fs::create_dir_all(dir.join(&path).parent().ok_or_else(absent)?)?;
                Some(fs::File::create_new(dir.join(&path))?)
            } else {
                None
            };
            let mut sha = Sha256::new();
            let mut total = 0;
            loop {
                let n = reader.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                total += n as u64;
                sha.update(&buf[..n]);
                if let Some(file) = &mut output {
                    file.write_all(&buf[..n])?;
                }
            }
            ensure!(
                total == size && hex::encode(sha.finalize()) == object.sha256,
                Status::data_loss("resource file damaged")
            );
            if let (Some(file), Some((_, manifest))) = (output, &mut dest) {
                file.sync_all()?;
                manifest.insert(path, object.sha256.clone());
            }
        }
        Ok(())
    }
}

fn runtime() -> R<tokio::runtime::Runtime> {
    Ok(tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?)
}

pub(crate) fn localize(db: &Connection) -> R<()> {
    db.execute(
        "DELETE FROM settings WHERE key='object-storage' OR key LIKE 's3-attachment/%'
        OR key LIKE 'resource-ref/%' OR key LIKE 'resource-s3/%' OR key LIKE 'resource-disk/%'",
        [],
    )?;
    Ok(())
}

pub(crate) fn retire(db: &Connection, repo: &str) -> R<()> {
    db.execute(
        "DELETE FROM settings WHERE key IN (
            SELECT 'resource-ref/issue-attachments/' || id FROM issue_attachments WHERE repo=?1
            UNION ALL SELECT 'resource-ref/release-assets/' || id FROM assets WHERE repo=?1
            UNION ALL SELECT 'resource-ref/lfs/' || repo || '/' || oid FROM lfs_objects WHERE repo=?1
        )",[&repo])?;
    db.execute(
        "UPDATE settings SET value='retired' WHERE value='stored' AND key IN
        (SELECT 's3-attachment/' || id FROM issue_attachments WHERE repo=?)",
        [&repo],
    )?;
    Ok(())
}

// 停服独占锁下，只回收外置登记。派生仓库仍引用的物理对象必须保留。
pub(crate) fn collect(root: &Path, db: &Connection) -> R<()> {
    db.execute(
        "DELETE FROM settings WHERE key LIKE 'resource-ref/%' AND key NOT IN (
        SELECT 'resource-ref/issue-attachments/' || id FROM issue_attachments
        UNION ALL SELECT 'resource-ref/release-assets/' || id FROM assets
        UNION ALL SELECT 'resource-ref/lfs/' || repo || '/' || oid FROM lfs_objects)",
        [],
    )?;
    let keys = db.rows(
        "SELECT s.key,s.value FROM settings s WHERE
        ((s.key LIKE 'resource-s3/%' OR s.key LIKE 'resource-disk/%') AND s.key NOT IN
        (SELECT value FROM settings WHERE key LIKE 'resource-ref/%'))
        OR (s.key LIKE 's3-attachment/%' AND (s.value='retired' OR
        (s.value IN ('pending','stored') AND NOT EXISTS
        (SELECT 1 FROM issue_attachments a WHERE a.id=substr(s.key,length('s3-attachment/')+1)))))",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )?;
    if keys.is_empty() {
        return Ok(());
    }
    let rt = runtime()?;
    let mut client = None;
    for (key, value) in keys {
        let loc = Location::parse(key, &value)?;
        if loc.base.is_none() && client.is_none() {
            client = Some(load(db)?.storage(root)?);
        }
        rt.block_on(loc.delete(client.as_ref()))?;
        db.execute("DELETE FROM settings WHERE key=?", [&loc.key])?;
    }
    Ok(())
}
