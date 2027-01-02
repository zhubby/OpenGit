// [INPUT]: 已通过 Git 预检的任务临时目录、本次来源授权范围和重新读取的引用
// [OUTPUT]: 有时间与空间上限的本机对象缓存，供原任务下一次预检使用
// [POS]: 独立导入进程持有缓存，只有对象文件可进入新裸仓，旧引用、配置和 LFS 文件不复用
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{Request, import_git};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fmt::Write,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tempfile::TempDir;
use tokio::io::AsyncReadExt;

const LIFETIME: Duration = Duration::from_secs(600);
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 2;
type Refs = BTreeMap<String, String>;

#[derive(PartialEq)]
struct Scope {
    source: String,
    instance: Option<String>,
    provider: Option<import_git::Provider>,
    branch: String,
    // 仅用于进程内比较，令牌和摘要都不写入目录。
    credential: [u8; 32],
}

impl From<&Request> for Scope {
    fn from(req: &Request) -> Self {
        Self {
            source: req.source.clone(),
            instance: req.instance.clone(),
            provider: req.provider,
            branch: req.branch.clone(),
            credential: Sha256::digest(req.token.as_bytes()).into(),
        }
    }
}

pub(crate) struct Seed {
    dir: TempDir,
    scope: Scope,
    refs: Refs,
    stored: Instant,
    files: Files,
}

#[derive(Default)]
pub(super) struct Cache(HashMap<String, Seed>);

impl Cache {
    pub(super) fn take(&mut self, req: &Request) -> Option<Seed> {
        self.0
            .remove(&req.id)
            .filter(|s| s.stored.elapsed() < LIFETIME && s.scope == Scope::from(req))
    }

    pub(super) fn remove(&mut self, id: &str) {
        self.0.remove(id);
    }

    pub(super) fn expire(&mut self) {
        self.0.retain(|_, s| s.stored.elapsed() < LIFETIME);
    }

    pub(super) fn insert(&mut self, id: String, seed: Seed) {
        self.expire();
        while self.0.len() >= MAX_ENTRIES
            || self.0.values().map(|s| s.files.bytes).sum::<u64>() + seed.files.bytes > MAX_BYTES
        {
            let Some(oldest) = self
                .0
                .iter()
                .min_by_key(|(_, s)| s.stored)
                .map(|(k, _)| k.clone())
            else {
                return;
            };
            self.remove(&oldest);
        }
        self.0.insert(id, seed);
    }
}

#[derive(Default, PartialEq)]
struct Files {
    bytes: u64,
    hashes: BTreeMap<PathBuf, [u8; 32]>,
}

fn hex_name(name: &str, n: usize) -> bool {
    name.len() == n && name.bytes().all(|b| b.is_ascii_hexdigit())
}

// 只在失败和命中时校验缓存文件。正常预检无需再读一遍大包。
async fn inventory(objects: &Path) -> Result<Files> {
    let mut files = Files::default();
    let mut buf = vec![0; 128 * 1024];
    for sub in fs::read_dir(objects)? {
        let sub = sub?;
        let name = sub.file_name();
        let name = name.to_string_lossy();
        ensure!(sub.file_type()?.is_dir(), "INVALID_CACHE");
        let pack = name == "pack";
        ensure!(
            pack || name == "info" || hex_name(&name, 2),
            "INVALID_CACHE"
        );
        for file in fs::read_dir(sub.path())? {
            let file = file?;
            let base = file.file_name();
            let base = base.to_string_lossy();
            let valid = if pack {
                base.strip_prefix("pack-")
                    .and_then(|s| s.split_once('.'))
                    .is_some_and(|(id, ext)| {
                        hex_name(id, 40) && matches!(ext, "idx" | "pack" | "rev")
                    })
            } else {
                name != "info" && hex_name(&base, 38)
            };
            ensure!(
                valid && file.file_type()?.is_file() && files.hashes.len() < 4096,
                "INVALID_CACHE"
            );
            ensure!(
                file.metadata()?.len() <= MAX_BYTES - files.bytes,
                "DISK_LIMIT"
            );
            let mut input = tokio::fs::File::open(file.path()).await?;
            let mut hash = Sha256::new();
            loop {
                let n = input.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                files.bytes += n as u64;
                ensure!(files.bytes <= MAX_BYTES, "DISK_LIMIT");
                hash.update(&buf[..n]);
            }
            files.hashes.insert(
                file.path().strip_prefix(objects)?.to_owned(),
                hash.finalize().into(),
            );
        }
    }
    ensure!(files.bytes != 0, "INVALID_CACHE");
    Ok(files)
}

impl Seed {
    pub(super) async fn save(req: &Request, tmp: TempDir, refs: Refs) -> Result<Self> {
        let root = tmp.path().parent().context("INVALID_CACHE")?;
        import_git::check_space(root, MAX_BYTES)?;
        let dir = tempfile::Builder::new().prefix("retry-").tempdir_in(root)?;
        let objects = dir.path().join("objects");
        fs::rename(tmp.path().join("repo.git/objects"), &objects)?;
        drop(tmp);
        // Git 可能自动生成 commit-graph。只保留对象和包索引，丢弃所有附加信息。
        if objects.join("info").try_exists()? {
            fs::remove_dir_all(objects.join("info"))?;
        }
        fs::create_dir(objects.join("info"))?;
        let files = inventory(&objects).await?;
        Ok(Self {
            dir,
            scope: Scope::from(req),
            refs,
            stored: Instant::now(),
            files,
        })
    }

    pub(crate) async fn install(self, git: &Path, refs: &Refs) -> Result<bool> {
        let tips = self.refs.values().collect::<HashSet<_>>();
        // 新公告的名字和对象 ID 已通过 advertised 校验。按引用名排序，一次写完，
        // 避免依次锁定、写入和同步数千个松散引用。
        let mut packed = String::new();
        let mut shared = HashSet::new();
        for (name, oid) in refs {
            if tips.contains(oid) {
                writeln!(packed, "{oid} {name}")?;
                shared.insert(oid);
            }
        }
        if shared.is_empty() {
            return Ok(false);
        }
        let objects = self.dir.path().join("objects");
        if inventory(&objects).await.ok().as_ref() != Some(&self.files) {
            return Ok(false);
        }
        // 先在空裸仓中换入对象库，仅用新公告仍允许访问的 tip 参与协商。
        fs::remove_dir_all(git.join("objects"))?;
        fs::rename(objects, git.join("objects"))?;
        fs::write(git.join("packed-refs"), packed)?;
        if shared.len() < tips.len() {
            // 权限缩小或分支已删除时，先移除只在旧引用下可达的对象，再访问上游。
            import_git::prune_retry(git).await?;
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import_worker::{Jobs, dispatch};
    use git2::Repository;

    fn request() -> Request {
        Request {
            action: "preview".into(),
            id: "a".repeat(32),
            source: "https://example.org/team/project.git".into(),
            provider: Some(import_git::Provider::GitLabSelfManaged),
            instance: Some("https://example.org".into()),
            token: "fixture-only".into(),
            ..Default::default()
        }
    }

    async fn fixture(root: &Path, req: &Request) -> Result<Seed> {
        let tmp = tempfile::tempdir_in(root)?;
        let git = tmp.path().join("repo.git");
        let repo = Repository::init_bare(&git)?;
        let id = repo.blob(b"reachable")?;
        let extra = repo.blob(b"removed")?;
        fs::create_dir(git.join("import-lfs"))?;
        fs::write(git.join("import-lfs/partial"), "partial")?;
        fs::write(git.join("objects/info/commit-graph"), "old index")?;
        let refs = Refs::from([
            ("refs/tags/a".into(), id.to_string()),
            ("refs/tags/b".into(), extra.to_string()),
        ]);
        drop(repo);
        Seed::save(req, tmp, refs).await
    }

    #[tokio::test]
    async fn retry_scope_requires_original_job_source_and_credential() -> Result<()> {
        let root = tempfile::tempdir()?;
        let req = request();
        let mut cache = Cache::default();
        for change in 0..5 {
            let seed = fixture(root.path(), &req).await?;
            let path = seed.dir.path().to_owned();
            cache.insert(req.id.clone(), seed);
            let mut other = request();
            other.id = "b".repeat(32);
            assert!(cache.take(&other).is_none());
            assert!(path.exists());
            other.id = req.id.clone();
            match change {
                0 => other.token.push('x'),
                1 => other.source.push('x'),
                2 => other.instance = None,
                3 => other.provider = Some(import_git::Provider::Ghes),
                _ => other.branch = "new".into(),
            }
            assert!(cache.take(&other).is_none());
            assert!(!path.exists());
        }
        Ok(())
    }

    #[tokio::test]
    async fn expire_bound_and_consume_once() -> Result<()> {
        let root = tempfile::tempdir()?;
        let req = request();
        let mut cache = Cache::default();
        for i in 0..3 {
            let mut seed = fixture(root.path(), &req).await?;
            seed.stored -= Duration::from_secs(3 - i);
            cache.insert(i.to_string(), seed);
        }
        assert_eq!(cache.0.len(), 2);
        assert!(!cache.0.contains_key("0"));
        let mut seed = fixture(root.path(), &req).await?;
        seed.files.bytes = MAX_BYTES;
        cache.insert(req.id.clone(), seed);
        assert_eq!(cache.0.len(), 1);
        let mut seed = cache.take(&req).unwrap();
        assert!(cache.take(&req).is_none());
        seed.stored -= LIFETIME;
        cache.insert(req.id.clone(), seed);
        assert!(cache.take(&req).is_none());
        cache.insert(req.id.clone(), fixture(root.path(), &req).await?);
        cache.0.get_mut(&req.id).unwrap().stored -= LIFETIME;
        cache.expire();
        assert_eq!(fs::read_dir(root.path())?.count(), 0);
        Ok(())
    }

    #[tokio::test]
    async fn cleanup_or_cancel_discards_unpublishable_seed() -> Result<()> {
        let root = tempfile::tempdir()?;
        let jobs = Jobs::default();
        for action in ["cancel", "cleanup"] {
            let mut req = request();
            let seed = fixture(root.path(), &req).await?;
            let path = seed.dir.path().to_owned();
            assert_eq!(fs::read_dir(&path)?.count(), 1);
            assert!(path.join("objects").is_dir());
            jobs.lock().await.retries.insert(req.id.clone(), seed);
            for op in ["publish", "verify"] {
                let mut check = request();
                check.action = op.into();
                let err = dispatch(check, root.path(), &jobs).await.unwrap_err();
                assert_eq!(err.to_string(), "SNAPSHOT_EXPIRED");
            }
            req.action = action.into();
            dispatch(req, root.path(), &jobs).await?;
            assert!(!path.exists());
        }
        Ok(())
    }

    #[tokio::test]
    async fn prune_excludes_removed_objects_and_drops_old_names() -> Result<()> {
        let root = tempfile::tempdir()?;
        let seed = fixture(root.path(), &request()).await?;
        let retained = seed.refs["refs/tags/a"].clone();
        let removed = seed.refs["refs/tags/b"].parse()?;
        let refs = Refs::from([("refs/tags/new".into(), retained.clone())]);
        let git = root.path().join("new.git");
        drop(Repository::init_bare(&git)?);
        assert!(seed.install(&git, &refs).await?);
        let repo = Repository::open_bare(&git)?;
        assert_eq!(repo.refname_to_id("refs/tags/new")?.to_string(), retained);
        assert_eq!(repo.references()?.count(), 1);
        assert!(!repo.odb()?.exists(removed));
        assert!(!git.join("import-lfs").exists());
        assert!(!git.join("objects/info/commit-graph").exists());
        Ok(())
    }

    #[tokio::test]
    async fn cold_on_changed_bytes_no_common_tip_or_alternates() -> Result<()> {
        let root = tempfile::tempdir()?;
        for case in 0..3 {
            let seed = fixture(root.path(), &request()).await?;
            let mut refs = seed.refs.clone();
            let objects = seed.dir.path().join("objects");
            match case {
                0 => {
                    let path = objects.join(seed.files.hashes.keys().next().unwrap());
                    let mut data = fs::read(&path)?;
                    data[0] ^= 1;
                    fs::remove_file(&path)?;
                    fs::write(path, data)?;
                }
                1 => refs = Refs::from([("refs/tags/other".into(), "b".repeat(40))]),
                _ => fs::write(objects.join("info/alternates"), "/other")?,
            }
            let dir = tempfile::tempdir_in(root.path())?;
            drop(Repository::init_bare(dir.path())?);
            assert!(!seed.install(dir.path(), &refs).await?);
            assert_eq!(Repository::open_bare(dir.path())?.references()?.count(), 0);
        }
        Ok(())
    }
}
