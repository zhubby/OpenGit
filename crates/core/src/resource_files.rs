// [INPUT]: 授权后的资源标识、已校验的上传临时文件、版本化存储配置和位置登记
// [OUTPUT]: 按原位置读取的流、事务外传输与复核发布、派生仓库可共享的不可变 LFS 对象
// [POS]: 资源引用与物理对象分开登记，保持历史默认路径及旧 S3 附件可读
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{Storage, disk, load};
use crate::store::*;
use tempfile::NamedTempFile;
use tokio::io::AsyncRead;

#[derive(Clone)]
pub(crate) enum Resource {
    Issue(String),
    Asset(String),
    Lfs(String, String),
}

fn valid(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Resource {
    fn registered_lfs(&self, db: &Connection) -> R<bool> {
        let Self::Lfs(repo, oid) = self else {
            return Ok(false);
        };
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM lfs_objects WHERE repo=? AND oid=?)",
            params![repo, oid],
            |r| r.get(0),
        )
    }

    pub(super) fn category(&self) -> &'static str {
        match self {
            Self::Issue(_) => "issue-attachments",
            Self::Asset(_) => "release-assets",
            Self::Lfs(..) => "lfs",
        }
    }

    pub(super) fn reference(&self) -> String {
        let suffix = match self {
            Self::Issue(id) | Self::Asset(id) => id.clone(),
            Self::Lfs(repo, oid) => format!("{repo}/{oid}"),
        };
        format!("resource-ref/{}/{suffix}", self.category())
    }

    pub(super) fn relative(&self) -> R<PathBuf> {
        match self {
            Self::Issue(key) | Self::Asset(key) => {
                ensure!(valid(key, 32), bad("invalid resource id"));
                Ok(Path::new("blobs").join(key))
            }
            Self::Lfs(repo, oid) => {
                ensure!(
                    valid(repo, 32) && valid(oid, 64),
                    bad("invalid LFS resource")
                );
                Ok(Path::new("repos")
                    .join(repo)
                    .join("lfs/objects")
                    .join(&oid[..2])
                    .join(oid))
            }
        }
    }
}

// 路径来自写入时的登记。类别和 ID 只允许固定目录与随机十六进制名称。
#[derive(Clone, PartialEq)]
pub(super) struct Location {
    pub key: String,
    pub base: Option<PathBuf>,
    category: &'static str,
    id: String,
}

impl Location {
    pub(super) fn parse(key: String, value: &str) -> R<Self> {
        let invalid = || blocked("invalid resource location");
        let (kind, rest) = key.split_once('/').ok_or_else(invalid)?;
        let (category, id) = if kind == "s3-attachment" {
            ("issue-attachments", rest)
        } else {
            rest.split_once('/').ok_or_else(invalid)?
        };
        ensure!(valid(id, 32), invalid());
        let category = match category {
            "issue-attachments" => "issue-attachments",
            "release-assets" => "release-assets",
            "lfs" => "lfs",
            _ => return Err(invalid()),
        };
        let base = match kind {
            "resource-disk" => {
                ensure!(value.starts_with('/'), invalid());
                Some(PathBuf::from(value))
            }
            "resource-s3" | "s3-attachment" => None,
            _ => return Err(invalid()),
        };
        Ok(Self {
            id: id.to_owned(),
            category,
            base,
            key,
        })
    }

    pub(super) fn validate(&self, resource: &Resource) -> R<()> {
        ensure!(
            self.category == resource.category(),
            blocked("wrong resource category")
        );
        if let Resource::Issue(id) | Resource::Asset(id) = resource {
            ensure!(id == &self.id, blocked("wrong resource id"));
        }
        Ok(())
    }

    fn client(&self, storage: Option<&Storage>) -> R<Storage> {
        Ok(storage
            .ok_or_else(|| blocked("missing resource storage"))?
            .clone()
            .category(self.category))
    }

    pub(super) async fn read(&self, storage: Option<&Storage>, size: u64) -> R<Reader> {
        if let Some(base) = &self.base {
            let file = disk::get(base, self.category, &self.id, size)?;
            Ok(Box::new(tokio::fs::File::from_std(file)))
        } else {
            Ok(Box::new(self.client(storage)?.get(&self.id, size).await?))
        }
    }

    pub(super) async fn delete(&self, storage: Option<&Storage>) -> R<()> {
        if let Some(base) = &self.base {
            disk::delete(base, self.category, &self.id)
        } else {
            self.client(storage)?.delete(&self.id).await
        }
    }
}

pub(crate) type Reader = Box<dyn AsyncRead + Unpin + Send>;
pub(crate) enum Source {
    Local(fs::File),
    Object(Box<Storage>, String),
}
impl Source {
    pub(crate) async fn open(self, size: u64) -> R<Reader> {
        match self {
            Self::Local(file) => Ok(Box::new(tokio::fs::File::from_std(file))),
            Self::Object(client, key) => Ok(Box::new(client.get(&key, size).await?)),
        }
    }
}

fn locate(db: &Connection, resource: &Resource) -> R<Option<Location>> {
    if let Some(key) = setting(db, &resource.reference()).optional()? {
        let location = Location::parse(key.clone(), &setting(db, &key)?)?;
        location.validate(resource)?;
        return Ok(Some(location));
    }
    if let Resource::Issue(id) = resource {
        let key = format!("s3-attachment/{id}");
        match setting(db, &key).optional()?.as_deref() {
            None | Some("retired") => (),
            Some("stored") => return Ok(Some(Location::parse(key, "stored")?)),
            _ => return Err(blocked("invalid attachment reference")),
        }
    }
    Ok(None)
}

pub(crate) fn source(c: &Ctx, resource: Resource, size: i64) -> R<Source> {
    let size = u64::try_from(size)?;
    let path = resource.relative()?;
    let Some(loc) = locate(c.db, &resource)? else {
        let path = c.root.join(path);
        let meta =
            fs::symlink_metadata(&path).map_err(|_| Status::data_loss("missing resource file"))?;
        ensure!(
            meta.is_file() && meta.len() == size,
            blocked("resource file damaged")
        );
        return Ok(Source::Local(fs::File::open(path)?));
    };
    if let Some(dir) = loc.base {
        Ok(Source::Local(disk::get(&dir, loc.category, &loc.id, size)?))
    } else {
        Ok(Source::Object(
            Box::new(load(c.db)?.storage(c.root)?.category(loc.category)),
            loc.id,
        ))
    }
}

pub(crate) fn share_lfs(db: &Connection, from: &str, to: &str, oid: &str) -> R<bool> {
    let old = Resource::Lfs(from.into(), oid.into());
    let Some(loc) = locate(db, &old)? else {
        return Ok(false);
    };
    let new = Resource::Lfs(to.into(), oid.into());
    db.execute(
        "INSERT INTO settings(key,value) VALUES(?,?)",
        params![new.reference(), loc.key],
    )?;
    Ok(true)
}

fn persist(c: &Ctx, resource: &Resource, tmp: NamedTempFile) -> R<()> {
    let path = c.root.join(resource.relative()?);
    let parent = path.parent().ok_or_else(absent)?;
    if matches!(resource, Resource::Lfs(..)) {
        fs::create_dir_all(parent)?;
        tmp.persist(&path)?;
    } else {
        tmp.persist_noclobber(&path)?;
    }
    fs::File::open(parent)?.sync_all()?;
    Ok(())
}

struct Reservation {
    location: Location,
    storage: Option<Storage>,
    revision: u64,
    output: Option<disk::Output>,
}

impl Reservation {
    async fn write(&mut self, tmp: NamedTempFile, size: u64) -> R<()> {
        if let Some(output) = self.output.take() {
            tokio::task::spawn_blocking(move || output.write(tmp.path(), size)).await??;
        } else {
            self.location
                .client(self.storage.as_ref())?
                .put(&self.location.id, tmp.path(), size)
                .await?;
        }
        Ok(())
    }

    // 提交结果不明时先回读引用。未完成的登记留待停服回收。
    async fn discard(&self, app: &App) {
        let key = self.location.key.clone();
        let root = app.root.clone();
        let pending = tokio::task::spawn_blocking(move || -> R<bool> {
            let db = connect(&root)?;
            db.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM settings
                 WHERE key LIKE 'resource-ref/%' AND value=?)",
                [&key],
                |r| r.get(0),
            )
        })
        .await;
        if !matches!(pending, Ok(Ok(true)))
            || self.location.delete(self.storage.as_ref()).await.is_err()
        {
            return;
        }
        let root = app.root.clone();
        let key = self.location.key.clone();
        let _ = tokio::task::spawn_blocking(move || -> R<()> {
            let mut db = connect(&root)?;
            let tx = db.transaction()?;
            tx.execute("DELETE FROM settings WHERE key=?", [&key])?;
            tx.commit()
        })
        .await;
    }
}

enum Plan<T, P> {
    Published(T),
    Transfer(Box<P>),
}

// 先登记随机对象并提交，上传期间不占数据库写锁。默认布局继续在单次事务内原子发布。
pub(crate) async fn publish<T: Send + 'static>(
    app: &App,
    digest: String,
    resource: Resource,
    tmp: NamedTempFile,
    check: impl Fn(&Ctx) -> R<()> + Send + 'static,
    commit: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
) -> Result<T, Status> {
    let plan = app
        .run(digest.clone(), move |c| {
            check(c)?;
            let saved = load(c.db)?;
            let existing = resource.registered_lfs(c.db)?;
            let original = locate(c.db, &resource)?;
            let destination = if existing {
                original.as_ref().map(|loc| loc.base.clone())
            } else if saved.enabled {
                Some(None)
            } else if !saved.local_path.is_empty() {
                Some(Some(disk::resolve(c.root, &saved.local_path)?))
            } else {
                None
            };
            let Some(base) = destination else {
                let result = commit(c)?;
                persist(c, &resource, tmp)?;
                return Ok(Plan::Published(result));
            };
            let physical = match &resource {
                Resource::Lfs(..) => id(),
                Resource::Issue(id) | Resource::Asset(id) => id.clone(),
            };
            let provider = if base.is_some() { "disk" } else { "s3" };
            let key = format!("resource-{provider}/{}/{physical}", resource.category());
            let value = match &base {
                Some(path) => path
                    .to_str()
                    .ok_or_else(|| bad("invalid directory encoding"))?,
                None => "s3",
            };
            let location = Location::parse(key.clone(), value)?;
            let storage = if base.is_none() {
                Some(saved.storage(c.root)?)
            } else {
                None
            };
            c.db.execute(
                "INSERT INTO settings(key,value) VALUES(?,?)",
                params![key, value],
            )?;
            let size = tmp.as_file().metadata()?.len();
            let output = if let Some(base) = &base {
                c.app.ok_or_else(absent)?.check_space(base, size)?;
                Some(disk::reserve(base, location.category, &location.id)?)
            } else {
                None
            };
            let reservation = Reservation {
                location,
                storage,
                output,
                revision: saved.revision,
            };
            Ok(Plan::Transfer(Box::new((
                reservation,
                resource,
                tmp,
                size,
                check,
                commit,
                original,
            ))))
        })
        .await?;
    let (mut reservation, resource, tmp, size, check, commit, original) = match plan {
        Plan::Published(value) => return Ok(value),
        Plan::Transfer(pending) => *pending,
    };
    let key = reservation.location.key.clone();
    let revision = reservation.revision;
    let result = async {
        reservation.write(tmp, size).await.map_err(status)?;
        app.run(digest, move |c| {
            ensure!(load(c.db)?.revision == revision, stale());
            check(c)?;
            let current = locate(c.db, &resource)?;
            // 相同 OID 已被并发上传或派生操作登记，沿用胜出者的文件。
            if (current != original || original.is_none()) && resource.registered_lfs(c.db)? {
                return Ok((commit(c)?, false));
            }
            ensure!(current == original, stale());
            let result = commit(c)?;
            c.db.execute(
                "INSERT INTO settings(key,value) VALUES(?,?)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![resource.reference(), key],
            )?;
            Ok((result, true))
        })
        .await
    }
    .await;
    if !matches!(result, Ok((_, true))) {
        reservation.discard(app).await;
    }
    result.map(|(value, _)| value)
}
