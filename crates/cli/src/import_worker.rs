// [INPUT]: 本机套接字、来源凭证的平台和实例根地址（自建 GitLab 支持 HTTP 和 HTTPS）、临时 Git 授权和来源令牌
// [OUTPUT]: 仅本机调度器可见的占用任务 ID、预检清单和核验结果，错误响应仅包含固定原因
// [POS]: 独立导入进程，在本地套接字接收前等待连接名额。任务和凭证管理归 Web，管理临时快照与同任务短期重试对象
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::import_git::{self, Provider, Snapshot, Source, Target};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env, fs,
    net::IpAddr,
    os::unix::fs::{FileTypeExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream, lookup_host},
    sync::{Mutex, Semaphore, oneshot},
    time::timeout,
};

#[path = "import_retry.rs"]
pub(crate) mod retry;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Request {
    action: String,
    id: String,
    source: String,
    instance: Option<String>,
    provider: Option<Provider>,
    token: String,
    branch: String,
    repo: String,
    owner: String,
    name: String,
    login: String,
    grant: String,
    version: String,
    digest: String,
}
fn public(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(v) => {
            !v.is_loopback()
                && !v.is_private()
                && !v.is_unspecified()
                && !v.is_link_local()
                && !v.is_multicast()
                && !v.is_documentation()
                && !matches!(
                    v.octets(),
                    [0, ..] | [100, 64..=127, ..] | [198, 18..=19, ..] | [224..=255, ..]
                )
        }
        IpAddr::V6(v) => {
            (v.segments()[0] & 0xe000) == 0x2000
                && !matches!(v.segments(), [0x2001, 0xdb8, ..] | [0x2002, ..])
        }
    }
}
fn web_url(value: &str) -> Result<reqwest::Url> {
    ensure!(
        (value.starts_with("https://") || value.starts_with("http://"))
            && !value.contains(":///")
            && value.len() <= 1024
            && !value.contains(['@', '?', '#', '%', '\\'])
            && !value.chars().any(|c| c.is_whitespace() || c.is_control())
            && !value.split('/').any(|part| matches!(part, "." | "..")),
        "SOURCE_URL"
    );
    let url = reqwest::Url::parse(value).context("SOURCE_URL")?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.host_str().is_some()
            && url.port() != Some(0)
            && !url.path().contains('%'),
        "SOURCE_URL"
    );
    Ok(url)
}

fn self_managed_instance(value: &str) -> Result<String> {
    let url = web_url(value)?;
    ensure!(
        !matches!(
            url.domain().map(|d| d.trim_end_matches('.')),
            Some("github.com" | "gitlab.com")
        ),
        "SOURCE_URL"
    );
    let base = url.as_str().trim_end_matches('/');
    let lower = base.to_ascii_lowercase();
    ensure!(
        !["/api/v3", "/api/v4", ".git"]
            .iter()
            .any(|suffix| lower.ends_with(suffix)),
        "SOURCE_URL"
    );
    Ok(base.to_owned())
}

fn project(req: &Request) -> Result<(reqwest::Url, Provider)> {
    let value = req.source.as_str();
    let url = web_url(value)?;
    let provider = req.provider.context("SOURCE_URL")?;
    ensure!(
        url.as_str() == value
            && (url.scheme() == "https" || provider == Provider::GitLabSelfManaged),
        "SOURCE_URL"
    );
    let base = match provider {
        Provider::GitHub => "https://github.com".to_owned(),
        Provider::GitLab => "https://gitlab.com".to_owned(),
        Provider::GitLabSelfManaged | Provider::Ghes => {
            self_managed_instance(req.instance.as_deref().context("SOURCE_URL")?)?
        }
    };
    let path = value
        .strip_prefix(&base)
        .and_then(|rest| rest.strip_prefix('/'))
        .context("SOURCE_URL")?;
    let parts = path
        .trim_end_matches('/')
        .strip_suffix(".git")
        .context("SOURCE_URL")?
        .split('/')
        .collect::<Vec<_>>();
    ensure!(
        parts.len() >= 2
            && (!provider.is_github() || parts.len() == 2)
            && parts.iter().all(|s| !s.is_empty()
                && !s.starts_with('.')
                && !s.contains("..")
                && *s != "-"
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))),
        "SOURCE_URL"
    );
    Ok((url, provider))
}

async fn source(req: &Request) -> Result<Source> {
    let (u, provider) = project(req)?;
    let cloud = matches!(provider, Provider::GitHub | Provider::GitLab);
    let host = u.host_str().context("SOURCE_URL")?.trim_matches(['[', ']']);
    let mut ips = lookup_host((host, u.port_or_known_default().context("SOURCE_URL")?))
        .await?
        .collect::<Vec<_>>();
    ips.sort_by_key(|addr| addr.is_ipv6());
    let addr = ips
        .into_iter()
        .find(|a| !cloud || public(a.ip()))
        .context("SOURCE_UNAVAILABLE")?;
    ensure!(
        req.token.len() <= 4096 && !req.token.chars().any(char::is_control),
        "SOURCE_URL"
    );
    let ca: Option<PathBuf> = match provider {
        Provider::GitLabSelfManaged => env::var_os("WEB_IMPORT_GITLAB_CA"),
        Provider::Ghes => env::var_os("WEB_IMPORT_GHES_CA"),
        Provider::GitHub | Provider::GitLab => None,
    }
    .filter(|path| u.scheme() == "https" && !path.is_empty())
    .map(PathBuf::from);
    Ok(Source {
        url: req.source.clone(),
        token: req.token.clone(),
        addr,
        provider,
        ca,
    })
}
fn target(req: &Request) -> Result<Target> {
    ensure!(
        valid_id(&req.repo)
            && !req.grant.is_empty()
            && [&req.owner, &req.name, &req.login]
                .iter()
                .all(|s| !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))),
        "TARGET_INVALID"
    );
    Ok(Target {
        host: env::var("OPENGIT_GRPC_TARGET")?,
        ca: env::var_os("OPENGIT_GRPC_CA_FILE").map(PathBuf::from),
        repo: req.repo.clone(),
        version: req.version.parse()?,
        login: req.login.clone(),
        token: req.grant.clone(),
        lfs_url: format!(
            "{}/{}/{}.git",
            env::var("WEB_IMPORT_LFS_ORIGIN")
                .unwrap_or_default()
                .trim_end_matches('/'),
            req.owner,
            req.name
        ),
    })
}
fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
fn inspect(snapshot: &Snapshot) -> Value {
    let count = |s: &str| snapshot.refs.keys().filter(|k| k.starts_with(s)).count();
    let lfs = snapshot
        .lfs
        .iter()
        .map(|(oid, n)| json!({"oid":oid,"size":n.to_string()}))
        .collect::<Vec<_>>();
    json!({"branch":snapshot.branch,"branches":count("refs/heads/"),"tags":count("refs/tags/"),"notes":count("refs/notes/"),"objects":snapshot.objects,"bytes":snapshot.bytes.to_string(),"submodules":snapshot.submodules,"digest":snapshot.digest,"lfs":lfs})
}
async fn execute(req: &Request, root: &Path, retry: &mut Option<retry::Seed>) -> Result<Value> {
    let dir = root.join(&req.id);
    let bare = dir.join("repo.git");
    let file = dir.join("snapshot.json");
    match req.action.as_str() {
        "preview" => {
            let previous = retry.take();
            let upstream = source(req).await?;
            let tmp = tempfile::Builder::new()
                .prefix("incoming-")
                .tempdir_in(root)?;
            let git = tmp.path().join("repo.git");
            fs::create_dir(&git)?;
            let (snapshot, changed) = import_git::preview_retry(
                &git,
                &upstream,
                (!req.branch.is_empty()).then_some(req.branch.as_str()),
                previous,
            )
            .await?;
            if changed {
                *retry = retry::Seed::save(req, tmp, snapshot.refs).await.ok();
                bail!("SNAPSHOT_CHANGED");
            }
            if !snapshot.lfs.is_empty() {
                ensure!(
                    env::var("WEB_IMPORT_LFS_ORIGIN").is_ok_and(|s| s.starts_with("https://")),
                    "LFS_UNAVAILABLE"
                );
                if let Err(error) = import_git::download_lfs(&git, &upstream, &snapshot).await {
                    if matches!(
                        error.to_string().as_str(),
                        "LFS_BATCH" | "LFS_DOWNLOAD" | "LFS_MISSING"
                    ) {
                        *retry = retry::Seed::save(req, tmp, snapshot.refs).await.ok();
                    }
                    return Err(error);
                }
            }
            fs::write(
                tmp.path().join("snapshot.json"),
                serde_json::to_vec(&(&req.source, &snapshot))?,
            )?;
            if dir.exists() {
                fs::remove_dir_all(&dir)?;
            }
            fs::rename(tmp.path(), &dir)?;
            Ok(inspect(&snapshot))
        }
        "publish" | "verify" => {
            let (source, snapshot): (String, Snapshot) =
                serde_json::from_slice(&fs::read(file).context("SNAPSHOT_EXPIRED")?)?;
            ensure!(
                (req.source.is_empty() || source == req.source)
                    && (req.digest.is_empty() || snapshot.digest == req.digest)
                    && (req.branch.is_empty() || snapshot.branch == req.branch),
                "SNAPSHOT_CHANGED"
            );
            let dest = target(req)?;
            if req.action == "publish" {
                import_git::publish(&bare, &dest, &snapshot).await?;
                return Ok(json!({"state":"match"}));
            }
            match import_git::verify(&bare, &dest, &snapshot).await {
                Ok(true) => Ok(json!({"state":"match"})),
                Ok(false) => Ok(json!({"state":"empty"})),
                Err(e) if e.to_string() == "TARGET_CONFLICT" => Ok(json!({"state":"conflict"})),
                Err(e) => Err(e),
            }
        }
        "cleanup" => {
            if dir.exists() {
                fs::remove_dir_all(dir)?;
            }
            Ok(json!({}))
        }
        _ => bail!("INVALID_ACTION"),
    }
}
#[derive(Default)]
struct State {
    active: HashMap<String, Option<oneshot::Sender<()>>>,
    retries: retry::Cache,
}
type Jobs = Arc<Mutex<State>>;
async fn dispatch(req: Request, root: &Path, jobs: &Jobs) -> Result<Value> {
    if req.action == "health" {
        // Web 重启后，仍占用导入进程的旧任务可能已失去数据库租约。
        let state = jobs.lock().await;
        return Ok(json!({"ready":true,"active":state.active.keys().collect::<Vec<_>>()}));
    }
    ensure!(valid_id(&req.id), "INVALID_JOB");
    let (sender, receiver) = oneshot::channel();
    let mut retry = {
        let mut state = jobs.lock().await;
        if req.action == "cancel" {
            state.retries.remove(&req.id);
            if let Some(Some(tx)) = state.active.get_mut(&req.id).map(Option::take) {
                let _ = tx.send(());
            }
            return Ok(json!({}));
        }
        ensure!(
            !state.active.contains_key(&req.id)
                && (state.active.len() < 2 || req.action == "cleanup"),
            "BUSY"
        );
        state.active.insert(req.id.clone(), Some(sender));
        if req.action == "cleanup" {
            state.retries.remove(&req.id);
        }
        if req.action == "preview" {
            state.retries.take(&req)
        } else {
            None
        }
    };
    let outcome = tokio::select! {
        _=receiver=>Err(anyhow::anyhow!("CANCELLED")),
        result=timeout(Duration::from_secs(1800),execute(&req,root,&mut retry))=>result.unwrap_or_else(|_|Err(anyhow::anyhow!("TIMEOUT")))
    };
    let mut state = jobs.lock().await;
    if let Some(Some(_)) = state.active.remove(&req.id)
        && let Some(seed) = retry
    {
        state.retries.insert(req.id, seed);
    }
    outcome
}
async fn handle(stream: &mut UnixStream, root: &Path, jobs: &Jobs) -> Result<Value> {
    let mut line = Vec::new();
    timeout(
        Duration::from_secs(10),
        BufReader::new(stream)
            .take(32768)
            .read_until(b'\n', &mut line),
    )
    .await??;
    ensure!(line.last() == Some(&b'\n'), "INVALID_REQUEST");
    dispatch(serde_json::from_slice(&line)?, root, jobs).await
}
fn safe_error(e: &anyhow::Error) -> String {
    let code = e.to_string();
    if code.len() <= 48 && code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_') {
        code
    } else {
        "IMPORT_FAILED".into()
    }
}
pub async fn run() -> Result<()> {
    let socket = PathBuf::from(env::var("WEB_IMPORT_SOCKET")?);
    let root = Arc::new(PathBuf::from(env::var("WEB_IMPORT_DIR")?));
    fs::create_dir_all(&*root)?;
    fs::set_permissions(&*root, fs::Permissions::from_mode(0o700))?;
    let lock = fs::File::create(root.join(".worker.lock"))?;
    lock.try_lock()?;
    // 进程重启后没有对应的授权范围和文件摘要，残留的重试对象不能再用。
    for entry in fs::read_dir(&*root)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with("retry-") && entry.file_type()?.is_dir()
        {
            fs::remove_dir_all(entry.path())?;
        }
    }
    if let Ok(info) = fs::symlink_metadata(&socket) {
        ensure!(info.file_type().is_socket(), "invalid socket path");
        fs::remove_file(&socket)?;
    }
    let listener = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    let jobs = Jobs::default();
    let slots = Arc::new(Semaphore::new(16));
    let mut interval = tokio::time::interval(Duration::from_secs(60));
    loop {
        tokio::select! {
            _=interval.tick()=>{
                let mut state=jobs.lock().await;
                state.retries.expire();
                let active=&state.active;
                for entry in fs::read_dir(&*root)?.flatten(){
                    let name=entry.file_name();
                    let name=name.to_string_lossy();
                    if ((valid_id(&name) && !active.contains_key(name.as_ref())) || (name.starts_with("incoming-") && active.is_empty()))
                        && entry.metadata().and_then(|m|m.modified()).ok().and_then(|m|m.elapsed().ok()).is_some_and(|t|t.as_secs()>1800){
                        let _=fs::remove_dir_all(entry.path());
                    }
                }
            }
            // 满载时让突发健康检查留在系统的有界监听队列，避免接收后直接断开。
            result=async {
                let permit = slots.clone().acquire_owned().await?;
                let (stream, _) = listener.accept().await?;
                anyhow::Ok((stream, permit))
            }=>{
                let (mut stream, permit)=result?;
                let jobs=jobs.clone();
                let root=root.clone();
                tokio::spawn(async move{
                    let _permit=permit;
                    let result=match handle(&mut stream,&root,&jobs).await {
                        Ok(data)=>json!({"ok":true,"data":data}),
                        Err(e)=>json!({"ok":false,"error":safe_error(&e)})
                    };
                    let _=timeout(Duration::from_secs(10),stream.write_all(format!("{result}\n").as_bytes())).await;
                });
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn health_reports_tasks_until_their_workers_exit() {
        let jobs = Jobs::default();
        let id = "a".repeat(32);
        let health = || Request {
            action: "health".to_owned(),
            ..Default::default()
        };
        let root = Path::new(".");
        let (tx, _rx) = oneshot::channel();
        jobs.lock().await.active.insert(id.clone(), Some(tx));
        let cancel = Request {
            action: "cancel".to_owned(),
            id: id.clone(),
            ..Default::default()
        };
        dispatch(cancel, root, &jobs).await.unwrap();
        assert_eq!(
            dispatch(health(), root, &jobs).await.unwrap(),
            json!({"ready":true,"active":[id]})
        );
        jobs.lock().await.active.remove(&id);
        assert_eq!(
            dispatch(health(), root, &jobs).await.unwrap(),
            json!({"ready":true,"active":[]})
        );
    }

    fn preview(provider: Provider, instance: &str, source: &str) -> Request {
        Request {
            provider: Some(provider),
            instance: Some(instance.to_owned()),
            source: source.to_owned(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn http_gitlab_preview_uses_credential_instance_directly() {
        let req: Request = serde_json::from_value(json!({
            "action": "preview",
            "instance": "http://127.0.0.1:9876/git",
            "provider": "gitlab-self-managed",
            "source": "http://127.0.0.1:9876/git/org/group/repo.git"
        }))
        .unwrap();
        let upstream = source(&req).await.unwrap();
        assert_eq!(upstream.checked_url().unwrap().as_str(), req.source);
        assert!(upstream.ca.is_none());
    }

    #[test]
    fn only_explicit_self_managed_gitlab_accepts_http() {
        for base in ["http://git.example.org:8080/git", "http://example.org"] {
            let mut req = preview(
                Provider::GitLabSelfManaged,
                base,
                &format!("{base}/org/repo.git"),
            );
            assert!(project(&req).is_ok());
            for provider in [
                None,
                Some(Provider::Ghes),
                Some(Provider::GitLab),
                Some(Provider::GitHub),
            ] {
                req.provider = provider;
                assert!(project(&req).is_err());
            }
            req.provider = Some(Provider::GitLabSelfManaged);
            req.instance = None;
            assert!(project(&req).is_err());
        }
    }

    #[test]
    fn scoped_preview_rejects_scheme_host_port_and_path_drift() {
        let instance = "http://git.example.org:8080/git";
        for base in [
            "https://git.example.org:8080/git",
            "http://git.example.org:8080",
            "http://git.example.org:8080/git2",
            "http://git.example.org/git",
            "http://git.example.org.evil.org:8080/git",
            "http://other.example.org",
        ] {
            let req = preview(
                Provider::GitLabSelfManaged,
                instance,
                &format!("{base}/org/project.git"),
            );
            assert!(project(&req).is_err(), "{base}");
        }
        for provider in [Provider::GitLabSelfManaged, Provider::Ghes] {
            let base = "https://git.example.org:8080/git";
            for source in [
                "http://git.example.org:8080/git/org/project.git",
                "https://other.example.org/org/project.git",
                "https://git.example.org:8080/git2/org/project.git",
                "https://git.example.org:8080/git/project.git",
                "https://git.example.org:8080/git/org/project.git?token",
                "https://git.example.org:8080/git/org/../project.git",
            ] {
                assert!(
                    project(&preview(provider, base, source)).is_err(),
                    "{source}"
                );
            }
        }
    }

    #[test]
    fn reject_invalid_self_managed_instances() {
        for input in [
            "http://github.com",
            "http://GITLAB.com./git",
            "http://user@example.org",
            "http:///example.org",
            "http://example.org/../git",
            "http://example.org?x",
            "http://example.org:0",
            "http://example.org/git/API/v4/",
            "http://example.org/api/v3",
            "http://example.org/group/project.git/",
            "http://example.org/%2e%2e",
            "https://github.com",
            "https://GITLAB.com:443/prefix",
            "https://github.com./prefix",
            "https://user:pass@example.org",
            "https://example.org?query",
            "https://example.org#fragment",
            "https://example.org/../path",
            "https://example.org/%2e%2e/path",
        ] {
            assert!(self_managed_instance(input).is_err(), "{input}");
        }
    }

    #[test]
    fn project_layout_follows_credential_provider() {
        for (provider, base) in [
            (Provider::GitHub, "https://github.com"),
            (Provider::GitLab, "https://gitlab.com"),
            (Provider::Ghes, "https://git.example.org:8443/enterprise"),
            (
                Provider::GitLabSelfManaged,
                "https://git.example.org:8443/git",
            ),
            (
                Provider::GitLabSelfManaged,
                "http://git.example.org:8080/git",
            ),
        ] {
            let req = preview(provider, base, &format!("{base}/org/project.git"));
            assert_eq!(project(&req).unwrap().1, provider);
            let group = preview(provider, base, &format!("{base}/org/team/project.git"));
            assert_eq!(project(&group).is_ok(), !provider.is_github());
        }
    }

    #[test]
    fn cloud_sources_require_their_public_routes() {
        for (provider, domain) in [
            (Provider::GitHub, "github.com"),
            (Provider::GitLab, "gitlab.com"),
        ] {
            let base = format!("https://{domain}");
            for source in [
                format!("http://{domain}/org/project.git"),
                format!("https://{domain}.example.org/org/project.git"),
                format!("https://{domain}@host/a/b.git"),
            ] {
                assert!(project(&preview(provider, &base, &source)).is_err());
            }
        }
        for ip in [
            "127.0.0.1",
            "169.254.169.254",
            "10.0.0.1",
            "::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(!public(ip.parse().unwrap()));
        }
    }
}
