// [INPUT]: 受信客户端的 Git 来源、导入进程核准的 HTTPS 或自建 GitLab HTTP 来源、隔离临时裸仓、按协议查询的来源公告、原任务的候选对象和临时目标授权
// [OUTPUT]: 完整引用与 LFS 清单、重试时仅保留可达对象的预检统计、受保护的原子推送和按引用核验
// [POS]: 导入进程与 og 共用，不检出仓库、不执行钩子、不递归访问子模块
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::import_worker::retry::Seed;
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use git2::{ObjectType as Kind, Oid, Repository};
use rustix::process::{Pid, Signal, kill_process_group};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    net::SocketAddr,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

pub use crate::import_lfs::download_lfs;

#[path = "import_refs.rs"]
mod import_refs;
#[path = "import_tree.rs"]
mod import_tree;
#[cfg(test)]
#[path = "import_git_tests.rs"]
mod scan_tests;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub enum Provider {
    #[serde(rename = "github")]
    GitHub,
    #[serde(rename = "gitlab")]
    GitLab,
    #[serde(rename = "gitlab-self-managed")]
    GitLabSelfManaged,
    #[serde(rename = "ghes")]
    Ghes,
}

impl Provider {
    pub(crate) fn is_github(self) -> bool {
        matches!(self, Self::GitHub | Self::Ghes)
    }

    pub(crate) fn username(self) -> &'static str {
        if self.is_github() {
            "x-access-token"
        } else {
            "oauth2"
        }
    }
}

pub struct Source {
    pub url: String,
    pub provider: Provider,
    pub token: String,
    pub ca: Option<PathBuf>,
    pub addr: SocketAddr,
}

impl Source {
    pub(crate) fn checked_url(&self) -> Result<reqwest::Url> {
        let url = reqwest::Url::parse(&self.url).context("SOURCE_URL")?;
        ensure!(
            (url.scheme() == "https"
                || (url.scheme() == "http" && self.provider == Provider::GitLabSelfManaged))
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.port_or_known_default() == Some(self.addr.port()),
            "SOURCE_URL"
        );
        Ok(url)
    }
}

pub struct Target {
    pub host: String,
    pub token: String,
    pub ca: Option<PathBuf>,
    pub repo: String,
    pub version: i64,
    pub login: String,
    pub lfs_url: String,
}
type Refs = BTreeMap<String, String>;
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Snapshot {
    pub branch: String,
    pub refs: Refs,
    pub digest: String,
    pub objects: u64,
    pub bytes: u64,
    pub submodules: u64,
    pub lfs: BTreeMap<String, i64>,
}

fn scoped(name: &[u8]) -> bool {
    ["refs/heads/", "refs/tags/", "refs/notes/"]
        .iter()
        .any(|p| name.starts_with(p.as_bytes()))
}

pub(crate) fn digest(refs: &Refs) -> String {
    let mut hash = Sha256::new();
    for (name, oid) in refs {
        hash.update(format!("{name}\t{oid}\n"));
    }
    hex::encode(hash.finalize())
}

fn advertised(output: &str) -> Result<(Option<String>, Refs)> {
    let mut refs = Refs::new();
    let mut branch = None;
    for line in output.lines() {
        let (oid, key) = line.split_once('\t').context("INVALID_REFS")?;
        if key == "HEAD" {
            if let Some(name) = oid.strip_prefix("ref: refs/heads/") {
                ensure!(branch.replace(name.to_string()).is_none(), "INVALID_REFS");
            }
            continue;
        }
        if !scoped(key.as_bytes()) || key.ends_with("^{}") {
            continue;
        }
        ensure!(
            oid.len() == 40 && oid.bytes().all(|b| b.is_ascii_hexdigit()),
            "UNSUPPORTED_OBJECT_FORMAT"
        );
        ensure!(
            key.len() < 512
                && git2::Reference::is_valid_name(key)
                && !key.chars().any(char::is_control),
            "INVALID_REFS"
        );
        ensure!(
            refs.insert(key.to_string(), oid.to_lowercase()).is_none(),
            "INVALID_REFS"
        );
        ensure!(refs.len() <= 4096, "REF_LIMIT");
    }
    Ok((branch, refs))
}

fn pointer(data: &[u8]) -> Result<Option<(String, i64)>> {
    let Ok(text) = std::str::from_utf8(data) else {
        return Ok(None);
    };
    let mut lines = text.lines();
    if lines.next() != Some("version https://git-lfs.github.com/spec/v1") {
        return Ok(None);
    }
    let oid = lines
        .find(|s| !s.starts_with("ext-"))
        .and_then(|s| s.strip_prefix("oid sha256:"))
        .context("LFS_INVALID")?;
    let size = lines
        .next()
        .and_then(|s| s.strip_prefix("size "))
        .and_then(|s| s.parse::<i64>().ok())
        .context("LFS_INVALID")?;
    ensure!(
        size >= 0
            && lines.all(|line| line.is_empty())
            && oid.len() == 64
            && oid
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
        "LFS_INVALID"
    );
    Ok(Some((oid.to_owned(), size)))
}

#[derive(Default)]
struct Pending {
    todo: Vec<Oid>,
    seen: HashSet<Oid>,
}

impl Pending {
    // 多个版本可能共享相同树，入栈时去重，限制待处理引用的峰值内存。
    fn enqueue(&mut self, id: Oid) -> Result<()> {
        if self.seen.insert(id) {
            ensure!(self.seen.len() <= 1_000_000, "OBJECT_LIMIT");
            self.todo.push(id);
        }
        Ok(())
    }
}

#[cfg(test)]
async fn scan(dir: &Path, branch: &str, refs: Refs) -> Result<Snapshot> {
    scan_objects(dir, branch, refs, false).await
}

async fn scan_objects(dir: &Path, branch: &str, refs: Refs, reused: bool) -> Result<Snapshot> {
    let repo = Repository::open_bare(dir)?;
    ensure!(!repo.is_shallow(), "SHALLOW_SOURCE");
    let odb = repo.odb()?;
    let mut pending = Pending::default();
    let mut modules = HashSet::new();
    let mut bytes = 0;
    let mut lfs = BTreeMap::new();
    for (key, oid) in &refs {
        let id = Oid::from_str(oid)?;
        if !key.starts_with("refs/tags/") {
            ensure!(odb.read_header(id)?.1 == Kind::Commit, "INVALID_REF_TARGET");
        }
        pending.enqueue(id)?;
    }
    let mut trees = Vec::new();
    let mut reader = None;
    let mut processed = 0usize;
    while !pending.todo.is_empty() {
        while let Some(oid) = pending.todo.pop() {
            // 即使连续处理大量文件而无需等待管道，也要定期响应取消。
            processed += 1;
            if processed.is_multiple_of(1024) {
                tokio::task::yield_now().await;
            }
            let (n, kind) = odb.read_header(oid)?;
            ensure!(n <= 256 * 1024 * 1024, "OBJECT_TOO_LARGE");
            bytes += n as u64;
            match kind {
                Kind::Commit => {
                    let obj = repo.find_commit(oid)?;
                    pending.enqueue(obj.tree_id())?;
                    for id in obj.parent_ids() {
                        pending.enqueue(id)?;
                    }
                }
                Kind::Tree => {
                    trees.push((oid, n));
                    // 限制暂存的树描述符数量，不必等整个提交历史遍历完才开始读取。
                    if trees.len() == 4096 {
                        break;
                    }
                }
                Kind::Tag => pending.enqueue(repo.find_tag(oid)?.target_id())?,
                Kind::Blob => {
                    if n <= 1024
                        && let Some((key, size)) = pointer(odb.read(oid)?.data())?
                    {
                        ensure!(
                            lfs.insert(key, size)
                                .is_none_or(|previous| previous == size),
                            "LFS_CONFLICT"
                        );
                        ensure!(lfs.len() <= 10_000, "LFS_LIMIT");
                    }
                }
                _ => bail!("UNSUPPORTED_OBJECT"),
            }
        }
        if trees.is_empty() {
            break;
        }
        let mut visit = |id, module: bool| {
            if module {
                modules.insert(id);
                ensure!(modules.len() <= 1_000_000, "OBJECT_LIMIT");
            } else {
                pending.enqueue(id)?;
            }
            Ok(())
        };
        if reader.is_none() && trees.len() >= import_tree::BATCH {
            reader = Some(import_tree::TreeBatch::open(dir)?);
        }
        if let Some(batch) = reader.as_mut() {
            tokio::time::timeout(Duration::from_secs(900), batch.visit(&trees, visit))
                .await
                .context("GIT_TIMEOUT")??;
        } else {
            for &(id, _) in &trees {
                for entry in repo.find_tree(id)?.iter() {
                    visit(entry.id(), entry.filemode_raw() == 0o160000)?;
                }
            }
        }
        trees.clear();
    }
    if let Some(batch) = reader {
        tokio::time::timeout(Duration::from_secs(900), batch.finish())
            .await
            .context("GIT_TIMEOUT")??;
    }
    ensure!(
        lfs.values()
            .try_fold(0_i64, |sum, n| sum.checked_add(*n))
            .is_some(),
        "LFS_LIMIT"
    );
    // 删除分支、改写历史后，旧包可能含新清单不可达的对象。检查全库，不仅比较 tip。
    if reused {
        let mut extra = false;
        odb.foreach(|oid| {
            extra |= !pending.seen.contains(oid);
            true
        })?;
        ensure!(!extra, "INVALID_REFS");
    }
    Ok(Snapshot {
        branch: branch.to_owned(),
        digest: digest(&refs),
        refs,
        objects: pending.seen.len() as u64,
        bytes,
        submodules: modules.len() as u64,
        lfs,
    })
}

// Git 子进程仅继承已知 PATH，来源与目标不共用认证头、凭据助手、代理或地址重写。
fn isolated(protocol: &str) -> Result<Command> {
    let exe = std::env::current_exe()?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut git = Command::new("git");
    git.env_clear()
        .env(
            "PATH",
            std::env::join_paths(
                std::iter::once(exe.parent().context("GIT_PATH")?.to_path_buf())
                    .chain(std::env::split_paths(&path)),
            )?,
        )
        .env("GIT_ALLOW_PROTOCOL", protocol)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "fetch.fsckObjects=true",
            "-c",
            "http.followRedirects=false",
            "-c",
            "http.lowSpeedLimit=1",
            "-c",
            "http.lowSpeedTime=30",
            "-c",
            "credential.helper=",
        ])
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    Ok(git)
}

fn upstream(source: &Source) -> Result<Command> {
    let url = source.checked_url()?;
    let mut cmd = isolated(url.scheme())?;
    let server = url.host_str().context("SOURCE_URL")?;
    let ip = match source.addr.ip() {
        std::net::IpAddr::V4(addr) => addr.to_string(),
        std::net::IpAddr::V6(addr) => format!("[{addr}]"),
    };
    cmd.arg("-c").arg(format!(
        "http.curloptResolve={server}:{}:{ip}",
        source.addr.port()
    ));
    if let Some(ca) = &source.ca {
        cmd.env("GIT_SSL_CAINFO", ca);
    }
    if !source.token.is_empty() {
        let encoded = STANDARD.encode(format!("{}:{}", source.provider.username(), source.token));
        cmd.env("OG_IMPORT_AUTH", format!("Authorization: Basic {encoded}"))
            .arg("--config-env=http.extraHeader=OG_IMPORT_AUTH");
    }
    Ok(cmd)
}
fn destination(target: &Target) -> Result<Command> {
    let mut cmd = isolated("opengit")?;
    cmd.env("OPENGIT_HOST", &target.host)
        .env("OPENGIT_TOKEN", &target.token);
    if let Some(ca) = &target.ca {
        cmd.env("OPENGIT_CA", ca);
    }
    Ok(cmd)
}

// 取消、超时或超出输出预算时，一并结束仍在传输的 HTTP(S) 和 gRPC 子进程。
struct GitGroup(tokio::process::Child);
impl Drop for GitGroup {
    fn drop(&mut self) {
        if let Some(pid) = self.0.id().and_then(|id| Pid::from_raw(id as i32)) {
            let _ = kill_process_group(pid, Signal::KILL);
        }
    }
}

async fn run(dir: &Path, cmd: &mut Command, error: &'static str) -> Result<String> {
    cmd.current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut group = GitGroup(
        cmd.process_group(0)
            .kill_on_drop(true)
            .spawn()
            .context("GIT_UNAVAILABLE")?,
    );
    let child = &mut group.0;
    let mut stdout = child
        .stdout
        .take()
        .context("GIT_OUTPUT")?
        .take(4 * 1024 * 1024);
    let mut output = Vec::new();
    tokio::time::timeout(Duration::from_secs(900), async {
        stdout.read_to_end(&mut output).await?;
        ensure!(stdout.limit() > 0, "REF_LIMIT");
        ensure!(child.wait().await?.success(), error);
        String::from_utf8(output).context("INVALID_REFS")
    })
    .await
    .context("GIT_TIMEOUT")?
}

pub(crate) async fn capture(
    dir: &Path,
    url: &str,
    branch: Option<&str>,
    source: impl Fn() -> Result<Command>,
) -> Result<Snapshot> {
    Ok(capture_refs(dir, url, branch, source, Capture::CommandLine)
        .await?
        .0)
}

async fn capture_refs(
    dir: &Path,
    url: &str,
    branch: Option<&str>,
    source: impl Fn() -> Result<Command>,
    mode: Capture,
) -> Result<(Snapshot, bool)> {
    let listing = if matches!(mode, Capture::Worker(_)) {
        import_refs::list(dir, source()?, url).await?
    } else {
        run(
            dir,
            source()?.args([
                "ls-remote",
                "--symref",
                "--",
                url,
                "HEAD",
                "refs/heads/*",
                "refs/tags/*",
                "refs/notes/*",
            ]),
            "SOURCE_UNAVAILABLE",
        )
        .await?
    };
    let (head, refs) = advertised(&listing)?;
    ensure!(!refs.is_empty(), "EMPTY_SOURCE");
    let branch = branch.or(head.as_deref()).context("BRANCH_REQUIRED")?;
    ensure!(
        refs.contains_key(&format!("refs/heads/{branch}")),
        "BRANCH_REQUIRED"
    );
    run(
        dir,
        isolated("file")?.args([
            "init",
            "--bare",
            "--quiet",
            "--template=",
            "--initial-branch",
            branch,
        ]),
        "GIT_INIT",
    )
    .await?;
    let allow_changed = matches!(mode, Capture::Worker(_));
    let reused = match mode {
        Capture::Worker(Some(seed)) => seed.install(dir, &refs).await?,
        _ => false,
    };
    let mut fetch = source()?;
    // 临时裸仓只用于扫描和发布。避免自动维护再次锁定、打包并删除大量松散引用。
    fetch.args(["fetch", "--no-auto-maintenance", "--no-write-commit-graph"]);
    if reused {
        fetch.args(["--atomic", "--prune", "--force"]);
    }
    run(
        dir,
        fetch
            .args(["--quiet", "--no-tags", "--no-recurse-submodules", "--", url])
            .args(crate::mirror::REFS),
        "SOURCE_UNAVAILABLE",
    )
    .await?;
    let local = run(dir, isolated("file")?.args(["show-ref"]), "INVALID_REFS").await?;
    let actual = advertised(&local.replace(' ', "\t"))?.1;
    let changed = actual != refs;
    ensure!(
        !changed || (allow_changed && actual.contains_key(&format!("refs/heads/{branch}"))),
        "SNAPSHOT_CHANGED"
    );
    let scan_dir = dir.to_path_buf();
    let branch = branch.to_string();
    // libgit2 的同步遍历留在阻塞线程。外层被取消时也要中断管道读取并回收 Git 进程组。
    let (_guard, cancelled) = tokio::sync::oneshot::channel::<()>();
    let snapshot = tokio::task::spawn_blocking(move || {
        tokio::runtime::Handle::current().block_on(async {
            tokio::select! {
                _ = cancelled => bail!("CANCELLED"),
                result = scan_objects(&scan_dir, &branch, actual, reused) => result,
            }
        })
    })
    .await??;
    Ok((snapshot, changed))
}

pub(crate) async fn prune_retry(dir: &Path) -> Result<()> {
    // 在隔离裸仓中重新打包并清理松散对象。此时尚未抓取，也没有并发写入。
    run(
        dir,
        isolated("file")?.args(["repack", "-adq", "--no-write-bitmap-index"]),
        "GIT_REPACK",
    )
    .await?;
    run(
        dir,
        isolated("file")?.args(["prune", "--expire=now"]),
        "GIT_PRUNE",
    )
    .await?;
    Ok(())
}

pub(super) const DEFAULT_QUOTA: u64 = 10 * 1024 * 1024 * 1024;
pub(super) fn check_space(dir: &Path, needed: u64) -> Result<()> {
    let fs = rustix::fs::statvfs(dir)?;
    let free = fs.f_bavail.saturating_mul(fs.f_frsize);
    ensure!(
        free.saturating_sub(64 * 1024 * 1024) >= needed.max(1),
        "DISK_LIMIT"
    );
    Ok(())
}

fn check_pack(dir: &Path) -> Result<()> {
    check_space(dir, 0)?;
    let path = dir.join("objects/pack");
    if !path.try_exists()? {
        return Ok(());
    }
    let mut bytes = 0u64;
    for entry in std::fs::read_dir(path)? {
        if let Ok(info) = entry?.metadata() {
            bytes = bytes.saturating_add(info.len());
            ensure!(bytes <= DEFAULT_QUOTA, "DISK_LIMIT");
        }
    }
    Ok(())
}

enum Capture {
    CommandLine,
    Worker(Option<Box<Seed>>),
}

pub async fn preview(dir: &Path, source: &Source, branch: Option<&str>) -> Result<Snapshot> {
    let (snapshot, changed) = preview_retry(dir, source, branch, None).await?;
    ensure!(!changed, "SNAPSHOT_CHANGED");
    Ok(snapshot)
}

pub(crate) async fn preview_retry(
    dir: &Path,
    source: &Source,
    branch: Option<&str>,
    retry: Option<Seed>,
) -> Result<(Snapshot, bool)> {
    // 导入进程与默认新仓配额一致。下载中的包也受限制，取消时结束整个 Git 进程组。
    check_space(dir, 0)?;
    let capture = capture_refs(
        dir,
        &source.url,
        branch,
        || upstream(source),
        Capture::Worker(retry.map(Box::new)),
    );
    tokio::pin!(capture);
    let mut timer = tokio::time::interval(Duration::from_millis(500));
    loop {
        tokio::select! {
            result = &mut capture => {
                let (snapshot, changed) = result?;
                check_pack(dir)?;
                ensure!(snapshot.bytes <= 16 * DEFAULT_QUOTA, "OBJECT_LIMIT");
                return Ok((snapshot, changed));
            }
            _ = timer.tick() => check_pack(dir)?,
        }
    }
}
pub(crate) async fn matches(
    dir: &Path,
    cmd: &mut Command,
    url: &str,
    snapshot: &Snapshot,
) -> Result<bool> {
    let out = run(
        dir,
        cmd.args(["ls-remote", "--symref", "--", url]),
        "VERIFY_UNAVAILABLE",
    )
    .await?;
    let (branch, refs) = advertised(&out)?;
    if refs.is_empty() {
        return Ok(false);
    }
    ensure!(
        branch.as_ref() == Some(&snapshot.branch) && refs == snapshot.refs,
        "TARGET_CONFLICT"
    );
    Ok(true)
}
pub async fn verify(dir: &Path, target: &Target, snapshot: &Snapshot) -> Result<bool> {
    let url = format!("opengit://{}/{}", target.host, target.repo);
    let found = matches(dir, &mut destination(target)?, &url, snapshot).await?;
    if found && !snapshot.lfs.is_empty() {
        crate::import_lfs::verify_target(target, snapshot).await?;
    }
    Ok(found)
}
pub(crate) async fn push(dir: &Path, cmd: &mut Command, url: &str, version: i64) -> Result<()> {
    run(
        dir,
        cmd.args(["push", "--quiet", "--atomic", "--push-option"])
            .arg(format!("opengit.import-empty={version}"))
            .args(["--", url])
            .args(crate::mirror::REFS),
        "PUSH_FAILED",
    )
    .await?;
    Ok(())
}
pub async fn publish(dir: &Path, target: &Target, snapshot: &Snapshot) -> Result<()> {
    let url = format!("opengit://{}/{}", target.host, target.repo);
    if matches(dir, &mut destination(target)?, &url, snapshot).await? {
        if !snapshot.lfs.is_empty() {
            crate::import_lfs::verify_target(target, snapshot).await?;
        }
        return Ok(());
    }
    if !snapshot.lfs.is_empty() {
        crate::import_lfs::upload(dir, target, snapshot).await?;
    }
    let pushed = push(dir, &mut destination(target)?, &url, target.version).await;
    if matches(dir, &mut destination(target)?, &url, snapshot).await? {
        return Ok(());
    }
    pushed?;
    bail!("VERIFY_EMPTY")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advertised_head_tags_and_digest() {
        let tag = "b".repeat(40);
        let tip = "a".repeat(40);
        let listing = format!(
            "ref: refs/heads/trunk\tHEAD\n{tip}\tHEAD\n{tag}\trefs/tags/v1\n{tip}\trefs/tags/v1^{{}}\n{tip}\trefs/pull/7/head\n{tip}\trefs/heads/trunk\n"
        );
        let (branch, refs) = advertised(&listing).unwrap();
        assert_eq!(branch.as_deref(), Some("trunk"));
        assert_eq!(refs.len(), 2);
        assert_eq!(refs["refs/tags/v1"], tag);
        assert_eq!(
            digest(&refs),
            hex::encode(Sha256::digest(format!(
                "refs/heads/trunk\t{tip}\nrefs/tags/v1\t{tag}\n"
            )))
        );
        for invalid in [
            format!("{}\trefs/heads/trunk", "a".repeat(64)),
            format!("{tip}\trefs/heads/../bad"),
            format!("{listing}{tip}\trefs/heads/trunk"),
            format!("{}\trefs/heads/trunk", "z".repeat(40)),
        ] {
            assert!(advertised(&invalid).is_err());
        }
    }

    #[test]
    fn advertised_ref_limit() {
        let oid = "a".repeat(40);
        let mut refs = (0..4096)
            .map(|i| format!("{oid}\trefs/heads/branch{i}\n"))
            .collect::<String>();
        assert_eq!(advertised(&refs).unwrap().1.len(), 4096);
        refs.push_str(&format!("{oid}\trefs/notes/commits\n"));
        assert_eq!(advertised(&refs).unwrap_err().to_string(), "REF_LIMIT");
    }

    #[test]
    fn accepts_git_lfs_blank_trailer_but_no_extra_fields() {
        let oid = "c".repeat(64);
        let text =
            format!("version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize 7\n\n");
        assert_eq!(pointer(text.as_bytes()).unwrap(), Some((oid, 7)));
        assert!(pointer(format!("{text}size 8\n").as_bytes()).is_err());
    }

    #[tokio::test]
    async fn ignores_submodule_and_rejects_conflicting_lfs_size() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init_bare(dir.path()).unwrap();
        let oid = "c".repeat(64);
        let pointer = |size: i64| {
            repo.blob(
                format!(
                    "version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize {size}\n"
                )
                .as_bytes(),
            )
            .unwrap()
        };
        let mut tree = repo.treebuilder(None).unwrap();
        tree.insert("module", Oid::from_str(&"f".repeat(40)).unwrap(), 0o160000)
            .unwrap();
        tree.insert("one", pointer(7), 0o100644).unwrap();
        tree.insert("two", pointer(7), 0o100644).unwrap();
        let read = |root: Oid| {
            scan(
                dir.path(),
                "trunk",
                BTreeMap::from([("refs/tags/tag".into(), root.to_string())]),
            )
        };
        let snapshot = read(tree.write().unwrap()).await.unwrap();
        assert_eq!(snapshot.objects, 2);
        assert_eq!(snapshot.submodules, 1);
        assert_eq!(snapshot.lfs.len(), 1);
        assert_eq!(snapshot.lfs[&oid], 7);
        tree.insert("two", pointer(8), 0o100644).unwrap();
        assert_eq!(
            read(tree.write().unwrap()).await.err().unwrap().to_string(),
            "LFS_CONFLICT"
        );
        assert_eq!(
            read(pointer(-1)).await.err().unwrap().to_string(),
            "LFS_INVALID"
        );
    }
}
