// [INPUT]: 本机套接字、GitHub/GitLab 来源实例、管理员登记的 HTTP 自建 GitLab 地址、临时 Git 授权和来源令牌
// [OUTPUT]: 仅本机调度器可见的占用任务 ID、预检清单和核验结果，错误响应仅包含固定原因
// [POS]: 独立导入进程。任务和凭证管理归 Web，临时目录只存放仓库快照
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

fn http_instances(list: &str) -> HashMap<String, Provider> {
    list.split(',')
        .map(str::trim)
        .filter(|s| s.starts_with("http://"))
        .filter_map(|s| self_managed_instance(s).ok())
        .map(|base| (base, Provider::GitLabSelfManaged))
        .collect()
}

fn project(
    req: &Request,
    registered: &HashMap<String, Provider>,
) -> Result<(reqwest::Url, Provider)> {
    let value = req.source.as_str();
    let url = web_url(value)?;
    ensure!(url.as_str() == value, "SOURCE_URL");
    let (base, provider) = if let Some(provider) = req.provider {
        let base = match provider {
            Provider::GitHub => "https://github.com".to_owned(),
            Provider::GitLab => "https://gitlab.com".to_owned(),
            Provider::GitLabSelfManaged | Provider::Ghes => {
                self_managed_instance(req.instance.as_deref().context("SOURCE_URL")?)?
            }
        };
        (base, provider)
    } else {
        registered
            .iter()
            .filter_map(|(base, provider)| {
                Some((
                    base,
                    value.strip_prefix(base)?.strip_prefix('/')?,
                    *provider,
                ))
            })
            .max_by_key(|(base, _, _)| base.len())
            .map(|(base, _, provider)| (base.clone(), provider))
            .context("SOURCE_URL")?
    };
    ensure!(
        url.scheme() == "https"
            || (req.provider == Some(Provider::GitLabSelfManaged)
                && registered.get(&base) == Some(&Provider::GitLabSelfManaged)),
        "SOURCE_URL"
    );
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

#[cfg(test)]
fn instances(gitlab: &str, ghes: &str) -> Result<HashMap<String, Provider>> {
    let mut registered = HashMap::from([
        ("https://github.com".to_owned(), Provider::GitHub),
        ("https://gitlab.com".to_owned(), Provider::GitLab),
    ]);
    for (list, provider) in [
        (gitlab, Provider::GitLabSelfManaged),
        (ghes, Provider::Ghes),
    ] {
        for input in list.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            ensure!(input.starts_with("https://"), "SOURCE_URL");
            let base = self_managed_instance(input)?;
            ensure!(
                registered
                    .insert(base, provider)
                    .is_none_or(|old| old == provider),
                "SOURCE_URL"
            );
        }
    }
    Ok(registered)
}

async fn source(req: &Request) -> Result<Source> {
    let registered =
        http_instances(&env::var("WEB_IMPORT_GITLAB_HTTP_INSTANCES").unwrap_or_default());
    let (u, provider) = project(req, &registered)?;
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
async fn execute(req: &Request, root: &Path) -> Result<Value> {
    let dir = root.join(&req.id);
    let bare = dir.join("repo.git");
    let file = dir.join("snapshot.json");
    match req.action.as_str() {
        "preview" => {
            let upstream = source(req).await?;
            let tmp = tempfile::Builder::new()
                .prefix("incoming-")
                .tempdir_in(root)?;
            let git = tmp.path().join("repo.git");
            fs::create_dir(&git)?;
            let snapshot = import_git::preview(
                &git,
                &upstream,
                (!req.branch.is_empty()).then_some(req.branch.as_str()),
            )
            .await?;
            if !snapshot.lfs.is_empty() {
                ensure!(
                    env::var("WEB_IMPORT_LFS_ORIGIN").is_ok_and(|s| s.starts_with("https://")),
                    "LFS_UNAVAILABLE"
                );
                import_git::download_lfs(&git, &upstream, &snapshot).await?;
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
type Jobs = Arc<Mutex<HashMap<String, Option<oneshot::Sender<()>>>>>;
async fn dispatch(req: Request, root: &Path, jobs: &Jobs) -> Result<Value> {
    if req.action == "health" {
        // Web 重启后，仍占用导入进程的旧任务可能已失去数据库租约。
        let active = jobs.lock().await;
        return Ok(json!({"ready":true,"active":active.keys().collect::<Vec<_>>()}));
    }
    ensure!(valid_id(&req.id), "INVALID_JOB");
    let (sender, receiver) = oneshot::channel();
    {
        let mut active = jobs.lock().await;
        if req.action == "cancel" {
            if let Some(Some(tx)) = active.get_mut(&req.id).map(Option::take) {
                let _ = tx.send(());
            }
            return Ok(json!({}));
        }
        ensure!(
            !active.contains_key(&req.id) && (active.len() < 2 || req.action == "cleanup"),
            "BUSY"
        );
        active.insert(req.id.clone(), Some(sender));
    }
    let outcome = tokio::select! {
        _=receiver=>Err(anyhow::anyhow!("CANCELLED")),
        result=timeout(Duration::from_secs(1800),execute(&req,root))=>result.unwrap_or_else(|_|Err(anyhow::anyhow!("TIMEOUT")))
    };
    jobs.lock().await.remove(&req.id);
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
                let active=jobs.lock().await;
                for entry in fs::read_dir(&*root)?.flatten(){
                    let name=entry.file_name();
                    let name=name.to_string_lossy();
                    if ((valid_id(&name) && !active.contains_key(name.as_ref())) || (name.starts_with("incoming-") && active.is_empty()))
                        && entry.metadata().and_then(|m|m.modified()).ok().and_then(|m|m.elapsed().ok()).is_some_and(|t|t.as_secs()>1800){
                        let _=fs::remove_dir_all(entry.path());
                    }
                }
            }
            result=listener.accept()=>{
                let (mut stream,_)=result?;
                let Ok(permit)=slots.clone().try_acquire_owned() else{continue};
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
        jobs.lock().await.insert(id.clone(), Some(tx));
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
        jobs.lock().await.remove(&id);
        assert_eq!(
            dispatch(health(), root, &jobs).await.unwrap(),
            json!({"ready":true,"active":[]})
        );
    }

    fn preview(url: &str) -> Request {
        Request {
            source: url.to_owned(),
            ..Default::default()
        }
    }

    #[test]
    fn scoped_preview_rejects_configuration_drift() {
        let instance = "https://git.example.org/enterprise";
        let req: Request = serde_json::from_value(json!({
            "action": "preview", "instance": instance, "provider": "ghes",
            "source": format!("{instance}/org/repo.git")
        }))
        .unwrap();
        assert!(project(&req, &HashMap::new()).is_ok());
        let drifted = Request {
            source: "https://other.example.org/org/repo.git".to_owned(),
            ..req
        };
        assert!(project(&drifted, &HashMap::new()).is_err());
        let req = Request {
            provider: Some(Provider::GitLabSelfManaged),
            source: "https://other.example.org/org/repo.git".to_owned(),
            instance: Some(instance.to_owned()),
            ..drifted
        };
        assert!(project(&req, &HashMap::new()).is_err());
    }

    #[test]
    fn http_requires_exact_self_managed_gitlab_registration() {
        let registered = http_instances(
            " http://Git.Example.org:8080/git/, http://example.org:80/, https://other.example.org ",
        );
        let preview_from = |base: &str| Request {
            source: format!("{base}/org/group/project.git"),
            instance: Some(base.to_owned()),
            provider: Some(Provider::GitLabSelfManaged),
            ..Default::default()
        };
        for base in ["http://git.example.org:8080/git", "http://example.org"] {
            let mut req = preview_from(base);
            assert!(project(&req, &HashMap::new()).is_err());
            assert!(project(&req, &registered).is_ok());
            for provider in [
                None,
                Some(Provider::Ghes),
                Some(Provider::GitLab),
                Some(Provider::GitHub),
            ] {
                req.provider = provider;
                assert!(project(&req, &registered).is_err());
            }
        }
        for base in [
            "http://git.example.org:8080",
            "http://git.example.org:8080/git2",
            "http://git.example.org:8080/git/org",
            "http://git.example.org/git",
            "http://git.example.org.evil.org:8080/git",
            "http://other.example.org",
        ] {
            assert!(project(&preview_from(base), &registered).is_err(), "{base}");
        }
        let mut req = preview_from("http://git.example.org:8080/git");
        req.source = "http://git.example.org:8080/git2/org/project.git".into();
        assert!(project(&req, &registered).is_err());
        req.source = "http://git.example.org:8080/git/org/project.git".into();
        req.instance = None;
        assert!(project(&req, &registered).is_err());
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
        ] {
            assert!(http_instances(input).is_empty(), "{input}");
        }
    }

    #[test]
    fn longest_instance_selects_provider_and_project_layout() {
        let registered = instances(
            " https://git.example.org:8443, https://other.example.org/git/ ",
            "https://GIT.example.org:8443/enterprise/,https://enterprise.example.org:443/",
        )
        .unwrap();
        for (url, provider) in [
            ("https://github.com/org/repo.git", Provider::GitHub),
            ("https://gitlab.com/group/team/repo.git", Provider::GitLab),
            (
                "https://git.example.org:8443/enterprise/org/repo.git",
                Provider::Ghes,
            ),
            (
                "https://enterprise.example.org/org/repo.git",
                Provider::Ghes,
            ),
            (
                "https://git.example.org:8443/enterprise2/team/repo.git",
                Provider::GitLabSelfManaged,
            ),
            (
                "https://other.example.org/git/group/team/repo.git",
                Provider::GitLabSelfManaged,
            ),
        ] {
            assert_eq!(project(&preview(url), &registered).unwrap().1, provider);
        }
        for invalid in [
            "https://git.example.org:8443/enterprise/org/team/repo.git",
            "https://git.example.org:8443/enterprise/repo.git",
            "https://git.example.org/enterprise/org/repo.git",
            "https://other.example.org/git2/org/repo.git",
            "https://enterprise.example.org.evil.org/org/repo.git",
        ] {
            assert!(
                project(&preview(invalid), &registered).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn reject_ambiguous_or_invalid_instances() {
        assert!(
            instances(
                "https://git.example.org/prefix/",
                "https://GIT.example.org:443/prefix"
            )
            .is_err()
        );
        for input in [
            "https://github.com",
            "https://GITLAB.com:443/prefix",
            "https://github.com./prefix",
            "http://example.org",
            "https://user:pass@example.org",
            "https://example.org?query",
            "https://example.org#fragment",
            "https://example.org/../path",
            "https://example.org/%2e%2e/path",
        ] {
            assert!(instances(input, "").is_err(), "{input}");
            assert!(instances("", input).is_err(), "{input}");
        }
    }

    #[test]
    fn exact_instances_and_public_routes() {
        let registered = instances("https://example.org:8443/git", "").unwrap();
        assert!(
            project(
                &preview("https://example.org:8443/git/a/b/c.git"),
                &registered
            )
            .is_ok()
        );
        for url in [
            "https://github.com/a/b/extra.git",
            "https://github.com@host/a/b.git",
            "https://example.org:8443/git2/a/b.git",
            "https://gitlab.com/g/../x.git",
            "https://github.com/a/b.git?token",
        ] {
            assert!(project(&preview(url), &registered).is_err());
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
