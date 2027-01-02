// [INPUT]: 已核准的 HTTPS 或自建 GitLab HTTP 来源、用户凭证、LFS 指针清单与限时 HTTPS 目标授权
// [OUTPUT]: 按批检查磁盘空间、限并发下载并逐对象校验的缓存、补传和远程回读
// [POS]: Git 引用发布前完成 LFS Basic 传输。忽略仓库提供的替代服务器，不转发跨站凭证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::import_git::{DEFAULT_QUOTA, Provider, Snapshot, Source, Target, check_space};
use anyhow::{Context, Result, ensure};
use futures_util::stream::{self, StreamExt, TryStreamExt};
use reqwest::{
    Client, Url,
    header::{ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE},
    redirect::Policy,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    net::{IpAddr, SocketAddr},
    path::Path,
    time::Duration,
};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncWriteExt},
};

const MIME: &str = "application/vnd.git-lfs+json";
const DOWNLOAD_CONCURRENCY: usize = 4;

struct Endpoint<'a> {
    client: Client,
    url: Url,
    user: &'a str,
    token: &'a str,
    source: Option<Provider>,
}

#[derive(Deserialize)]
struct Action {
    href: String,
    #[serde(default)]
    header: BTreeMap<String, String>,
}
#[derive(Deserialize)]
struct Record {
    oid: String,
    size: i64,
    error: Option<serde_json::Value>,
    #[serde(default)]
    actions: BTreeMap<String, Action>,
}
#[derive(Deserialize)]
struct Response {
    objects: Vec<Record>,
    transfer: Option<String>,
}

fn client(ca: Option<&Path>, resolve: Option<(&str, SocketAddr)>) -> Result<Client> {
    let mut builder = Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(900));
    if let Some((domain, addr)) = resolve {
        builder = builder.resolve(domain, addr);
    }
    if let Some(ca) = ca {
        builder =
            builder.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(ca)?)?);
    }
    Ok(builder.build()?)
}
fn target_url(url: &str) -> Result<Url> {
    let u = Url::parse(url).context("LFS_ENDPOINT")?;
    ensure!(
        u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && u.path().ends_with(".git"),
        "LFS_ENDPOINT"
    );
    Ok(u)
}

impl<'a> Endpoint<'a> {
    fn source(source: &'a Source) -> Result<Self> {
        let url = source.checked_url().context("LFS_ENDPOINT")?;
        let domain = url.host_str().context("LFS_ENDPOINT")?;
        ensure!(url.path().ends_with(".git"), "LFS_ENDPOINT");
        Ok(Self {
            url: url.clone(),
            client: client(source.ca.as_deref(), Some((domain, source.addr)))?,
            user: source.provider.username(),
            token: &source.token,
            source: Some(source.provider),
        })
    }
    fn target(target: &'a Target) -> Result<Self> {
        Ok(Self {
            url: target_url(&target.lfs_url)?,
            client: client(target.ca.as_deref(), None)?,
            user: &target.login,
            token: &target.token,
            source: None,
        })
    }
    fn object_prefix(&self) -> String {
        format!("{}/info/lfs/objects", self.url)
    }
    async fn batch(&self, op: &str, objects: &[(&String, &i64)]) -> Result<Vec<Record>> {
        let url = format!("{}/batch", self.object_prefix());
        let values: Vec<_> = objects
            .iter()
            .map(|(oid, size)| serde_json::json!({"oid":oid,"size":size}))
            .collect();
        let mut request = self
            .client
            .post(url)
            .header(ACCEPT, MIME)
            .header(CONTENT_TYPE, MIME)
            .json(&serde_json::json!({
                "operation":op, "transfers":["basic"], "objects":values, "hash_algo":"sha256"
            }));
        if !self.token.is_empty() {
            request = request.basic_auth(self.user, Some(self.token));
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("LFS_BATCH"))?;
        ensure!(response.status().is_success(), "LFS_BATCH");
        let mut bytes = Vec::new();
        while let Some(block) = response
            .chunk()
            .await
            .map_err(|_| anyhow::anyhow!("LFS_BATCH"))?
        {
            ensure!(
                bytes.len() + block.len() <= 1024 * 1024,
                "LFS_RESPONSE_LIMIT"
            );
            bytes.extend_from_slice(&block);
        }
        let mut result: Response =
            serde_json::from_slice(&bytes).map_err(|_| anyhow::anyhow!("LFS_BATCH"))?;
        ensure!(
            result.transfer.as_deref().is_none_or(|v| v == "basic")
                && result.objects.len() == objects.len(),
            "LFS_BATCH"
        );
        result.objects.sort_unstable_by(|a, b| a.oid.cmp(&b.oid));
        for (obj, (oid, size)) in result.objects.iter().zip(objects) {
            ensure!(
                obj.error.is_none() && obj.oid == **oid && obj.size == **size,
                "LFS_MISSING"
            );
        }
        Ok(result.objects)
    }
    async fn action(&self, item: &Record, op: &str) -> Result<reqwest::RequestBuilder> {
        let action = item.actions.get(op).context("LFS_MISSING")?;
        let url = Url::parse(&action.href).context("LFS_ACTION")?;
        let same = url.origin() == self.url.origin();
        ensure!(
            (url.scheme() == "https"
                || (same && op == "download" && self.source == Some(Provider::GitLabSelfManaged)))
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none(),
            "LFS_ACTION"
        );
        let project_object = same
            && (url.path() == format!("{}/info/lfs/objects/{}", self.url.path(), item.oid)
                || (self.source.is_some_and(|provider| !provider.is_github())
                    && url.path()
                        == format!("{}/gitlab-lfs/objects/{}", self.url.path(), item.oid)));
        let client = if same {
            if self.source.is_none() {
                ensure!(
                    url.as_str() == format!("{}/{}", self.object_prefix(), item.oid),
                    "LFS_ACTION"
                );
            }
            self.client.clone()
        } else {
            ensure!(op == "download", "LFS_ACTION");
            storage_client(self.source.context("LFS_ACTION")?, &self.url, &url).await?
        };
        let mut request = if op == "upload" {
            client.put(url)
        } else {
            client.get(url)
        };
        let mut authenticated = false;
        for (key, value) in &action.header {
            if key.eq_ignore_ascii_case("authorization") {
                ensure!(same && !authenticated, "LFS_ACTION");
                request = request.header(AUTHORIZATION, value);
                authenticated = true;
            } else if key.eq_ignore_ascii_case("accept") {
                request = request.header(ACCEPT, value);
            } else {
                ensure!(key.eq_ignore_ascii_case("content-type"), "LFS_ACTION");
                request = request.header(CONTENT_TYPE, value);
            }
        }
        if !authenticated && self.source.is_some() && !self.token.is_empty() && project_object {
            request = request.basic_auth(self.user, Some(self.token));
        }
        Ok(request)
    }
    async fn read(&self, obj: &Record, mut out: Option<&mut File>) -> Result<()> {
        let mut response = self
            .action(obj, "download")
            .await?
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("LFS_DOWNLOAD"))?;
        ensure!(
            response.status().is_success()
                && response
                    .content_length()
                    .is_none_or(|len| len == obj.size as u64),
            "LFS_DOWNLOAD"
        );
        let mut len = 0;
        let mut hash = Sha256::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| anyhow::anyhow!("LFS_DOWNLOAD"))?
        {
            len += chunk.len() as u64;
            ensure!(len <= obj.size as u64, "LFS_LENGTH");
            hash.update(&chunk);
            if let Some(file) = &mut out {
                file.write_all(&chunk).await?;
            }
        }
        ensure!(
            len == obj.size as u64 && hex::encode(hash.finalize()) == obj.oid,
            "LFS_INTEGRITY"
        );
        Ok(())
    }
}

// SaaS 的签名下载地址只允许对应的存储域名和公网 IPv4，使用独立根证书和 DNS 绑定。
async fn storage_client(provider: Provider, origin: &Url, url: &Url) -> Result<Client> {
    let domain = url.domain().context("LFS_ACTION")?;
    let allowed = match (provider, origin.domain()) {
        (Provider::GitHub, Some("github.com")) => {
            domain.ends_with(".githubusercontent.com") || domain.ends_with(".amazonaws.com")
        }
        (Provider::GitLab, Some("gitlab.com")) => {
            domain == "storage.googleapis.com"
                || domain.ends_with(".storage.googleapis.com")
                || domain.ends_with(".gitlab-static.net")
        }
        _ => false,
    };
    ensure!(
        allowed && url.port_or_known_default() == Some(443),
        "LFS_ACTION"
    );
    let addr = tokio::net::lookup_host((domain, 443))
        .await?
        .find(|addr| match addr.ip() {
            IpAddr::V4(ip) => {
                !ip.is_private()
                    && !ip.is_loopback()
                    && !ip.is_link_local()
                    && !ip.is_multicast()
                    && !ip.is_unspecified()
                    && !ip.is_broadcast()
                    && !ip.is_documentation()
                    && ip.octets()[0] != 0
                    && ip.octets()[0] < 240
                    && !matches!(ip.octets(), [100, 64..=127, ..] | [198, 18..=19, ..])
            }
            _ => false,
        })
        .context("LFS_ACTION")?;
    client(None, Some((domain, addr)))
}

async fn cached(path: &Path, obj: &Record) -> Result<bool> {
    let mut file = match File::open(path).await {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    if file.metadata().await?.len() != obj.size as u64 {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    let mut buf = vec![0; 65536];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hex::encode(hash.finalize()) == obj.oid)
}
fn manifest(snapshot: &Snapshot) -> Result<Vec<(&String, &i64)>> {
    ensure!(
        snapshot
            .lfs
            .values()
            .try_fold(0_i64, |a, b| a.checked_add(*b))
            .is_some_and(|total| total <= DEFAULT_QUOTA as i64),
        "LFS_LIMIT"
    );
    ensure!(
        snapshot.lfs.iter().all(|(oid, size)| oid.len() == 64
            && oid.bytes().all(|b| b.is_ascii_hexdigit())
            && *size >= 0),
        "LFS_INVALID"
    );
    Ok(snapshot.lfs.iter().collect())
}

async fn download_object(endpoint: &Endpoint<'_>, cache: &Path, obj: Record) -> Result<()> {
    let (file, tmp) = tempfile::NamedTempFile::new_in(cache)?.into_parts();
    let mut file = File::from_std(file);
    endpoint.read(&obj, Some(&mut file)).await?;
    file.flush().await?;
    file.sync_all().await?;
    tmp.persist(cache.join(&obj.oid))?;
    Ok(())
}

pub async fn download_lfs(dir: &Path, source: &Source, snapshot: &Snapshot) -> Result<()> {
    if snapshot.lfs.is_empty() {
        return Ok(());
    }
    let endpoint = Endpoint::source(source)?;
    let cache = dir.join("import-lfs");
    tokio::fs::create_dir_all(&cache).await?;
    for chunk in manifest(snapshot)?.chunks(32) {
        let mut missing = Vec::new();
        for obj in endpoint.batch("download", chunk).await? {
            if !cached(&cache.join(&obj.oid), &obj).await? {
                missing.push(obj);
            }
        }
        if missing.is_empty() {
            continue;
        }
        // 清单已校验非负大小和总配额。按整批未命中字节检查，避免并发下载重复计算可用空间。
        check_space(dir, missing.iter().map(|obj| obj.size as u64).sum())?;
        // 不派生后台任务。首个失败或上层取消会一并释放在途请求及未落盘的临时文件。
        stream::iter(missing)
            .map(|obj| download_object(&endpoint, &cache, obj))
            .buffer_unordered(DOWNLOAD_CONCURRENCY)
            .try_collect::<()>()
            .await?;
    }
    Ok(())
}

pub(super) async fn upload(dir: &Path, target: &Target, snapshot: &Snapshot) -> Result<()> {
    let dst = Endpoint::target(target)?;
    for chunk in manifest(snapshot)?.chunks(32) {
        for obj in dst.batch("upload", chunk).await? {
            if !obj.actions.contains_key("upload") {
                continue;
            }
            let path = dir.join("import-lfs").join(&obj.oid);
            ensure!(cached(&path, &obj).await?, "LFS_CACHE_MISSING");
            let resp = dst
                .action(&obj, "upload")
                .await?
                .header(CONTENT_LENGTH, obj.size)
                .body(File::open(path).await?)
                .send()
                .await
                .map_err(|_| anyhow::anyhow!("LFS_UPLOAD"))?;
            ensure!(resp.status().is_success(), "LFS_UPLOAD");
        }
        for obj in dst.batch("download", chunk).await? {
            dst.read(&obj, None).await?;
        }
    }
    Ok(())
}

pub(super) async fn verify_target(target: &Target, snapshot: &Snapshot) -> Result<()> {
    let dst = Endpoint::target(target)?;
    for chunk in manifest(snapshot)?.chunks(32) {
        for obj in dst.batch("download", chunk).await? {
            dst.read(&obj, None).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};

    const OID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn item(href: String) -> Record {
        Record {
            oid: OID.to_owned(),
            size: 1,
            error: None,
            actions: BTreeMap::from([(
                "download".to_string(),
                Action {
                    href,
                    header: BTreeMap::new(),
                },
            )]),
        }
    }

    #[tokio::test]
    async fn ghes_auth_is_scoped_to_its_own_lfs_objects() {
        let source = Source {
            url: "https://git.example.org:8443/ghes/group/project.git".into(),
            provider: Provider::Ghes,
            addr: "127.0.0.1:8443".parse().unwrap(),
            token: "test-only".into(),
            ca: None,
        };
        let endpoint = Endpoint::source(&source).unwrap();
        let download = item(format!("{}/{OID}", endpoint.object_prefix()));
        let request = endpoint
            .action(&download, "download")
            .await
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            request.headers()[AUTHORIZATION],
            format!("Basic {}", STANDARD.encode("x-access-token:test-only"))
        );
        let gitlab = item(format!("{}/gitlab-lfs/objects/{OID}", source.url));
        let request = endpoint
            .action(&gitlab, "download")
            .await
            .unwrap()
            .build()
            .unwrap();
        assert!(!request.headers().contains_key(AUTHORIZATION));
        let other = item(format!("https://objects.githubusercontent.com/{OID}"));
        assert!(endpoint.action(&other, "download").await.is_err());
    }

    #[tokio::test]
    async fn http_downloads_stay_on_self_managed_gitlab_and_targets_require_tls() {
        let mut source = Source {
            url: "http://git.example.org:8080/git/group/project.git".into(),
            provider: Provider::GitLabSelfManaged,
            addr: "127.0.0.1:8080".parse().unwrap(),
            token: "test-only".into(),
            ca: None,
        };
        assert!(target_url(&source.url).is_err());
        let endpoint = Endpoint::source(&source).unwrap();
        let url = format!("{}/gitlab-lfs/objects/{OID}", source.url);
        let request = endpoint
            .action(&item(url.clone()), "download")
            .await
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            request.headers()[AUTHORIZATION],
            format!("Basic {}", STANDARD.encode("oauth2:test-only"))
        );
        for other in [
            url.replace("8080", "8081"),
            url.replace("git.example.org", "other.example.org"),
            url.replace("http:", "https:"),
        ] {
            assert!(endpoint.action(&item(other), "download").await.is_err());
        }
        for provider in [Provider::GitHub, Provider::GitLab, Provider::Ghes] {
            source.provider = provider;
            assert!(Endpoint::source(&source).is_err());
        }
        source.provider = Provider::GitLabSelfManaged;
        source.url = source.url.replace("http:", "https:");
        let tls = Endpoint::source(&source).unwrap();
        assert!(tls.action(&item(url), "download").await.is_err());
    }

    #[tokio::test]
    async fn token_only_on_canonical_project_object() {
        let source = Source {
            url: "https://git.example.org/group/project.git".into(),
            provider: Provider::GitLabSelfManaged,
            addr: "127.0.0.1:443".parse().unwrap(),
            token: "test-only".into(),
            ca: None,
        };
        let endpoint = Endpoint::source(&source).unwrap();
        let prefix = endpoint.object_prefix();
        for (path, auth) in [
            (format!("{prefix}/{OID}"), true),
            (format!("{}/gitlab-lfs/objects/{OID}", source.url), true),
            (format!("{prefix}/../other/{OID}"), false),
            (format!("{prefix}/%2e%2e/other/{OID}"), false),
            (format!("{prefix}/{}", "b".repeat(64)), false),
        ] {
            let request = endpoint
                .action(&item(path), "download")
                .await
                .unwrap()
                .build()
                .unwrap();
            assert_eq!(request.headers().contains_key(AUTHORIZATION), auth);
        }
        let other = item(format!("https://elsewhere.example.org/{OID}"));
        assert!(endpoint.action(&other, "download").await.is_err());
    }
}
