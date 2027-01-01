// [INPUT]: 规范化的 S3 目标、仅在 Core 解封的凭据、资源分类与随机 ID 与本地暂存文件
// [OUTPUT]: 签名流式上传、限长下载、精确删除与三个资源前缀的并发读写探测
// [POS]: 资源文件的出站边界，核对实际请求源和 DNS，固定地址并禁止代理和重定向
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{store::*, webhook_target::public};
use reqwest::{Body, Client, StatusCode, Url, header::CONTENT_LENGTH, redirect::Policy};
use rustls::pki_types::{CertificateDer, pem::PemObject};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use std::{io, net::IpAddr};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    time::timeout,
};
use tokio_stream::StreamExt;
use tokio_util::io::StreamReader;

#[cfg(test)]
#[path = "s3_tests.rs"]
mod tests;

const SIGNATURE_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Target {
    pub(crate) endpoint: String,
    pub(crate) bucket: String,
    pub(crate) region: String,
    pub(crate) prefix: String,
    pub(crate) path_style: bool,
}

impl Default for Target {
    fn default() -> Self {
        Self {
            endpoint: String::new(),
            bucket: String::new(),
            region: "us-east-1".into(),
            prefix: String::new(),
            path_style: true,
        }
    }
}

fn allowed_origins() -> String {
    crate::config("S3_ALLOWED_ORIGINS")
        .and_then(|v| v.into_string().ok())
        .unwrap_or_default()
}

fn dns_name(name: &str) -> bool {
    name.len() <= 253
        && name.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

fn invalid() -> anyhow::Error {
    bad("invalid object storage target")
}

fn unavailable() -> anyhow::Error {
    blocked("object storage request failed")
}

impl Target {
    pub(crate) fn validate(&mut self) -> R<()> {
        self.checked_bucket(&allowed_origins()).map(|_| ())
    }

    fn checked_bucket(&mut self, allowed: &str) -> R<(Bucket, bool)> {
        let endpoint = self.endpoint.strip_suffix('/').unwrap_or(&self.endpoint);
        let (scheme, authority) = endpoint.split_once("://").ok_or_else(invalid)?;
        ensure!(
            endpoint.len() <= 512
                && (scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
                && !authority.is_empty()
                && !authority.ends_with(':')
                && authority
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b)),
            invalid()
        );
        let endpoint = Url::parse(endpoint).map_err(|_| invalid())?;
        ensure!(
            matches!(endpoint.scheme(), "http" | "https")
                && endpoint.port() != Some(0)
                && endpoint.host_str().is_some()
                && (self.path_style || endpoint.domain().is_some())
                && endpoint.domain().is_none_or(dns_name),
            invalid()
        );
        ensure!(
            (3..=63).contains(&self.bucket.len())
                && dns_name(&self.bucket)
                && self.bucket.parse::<IpAddr>().is_err(),
            bad("invalid object storage bucket")
        );
        ensure!(
            (1..=64).contains(&self.region.len())
                && self
                    .region
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
            bad("invalid object storage region")
        );
        ensure!(
            self.prefix.len() <= 512
                && (self.prefix.is_empty()
                    || self
                        .prefix
                        .split('/')
                        .all(|part| !matches!(part, "" | "." | "..")
                            && part
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)))),
            bad("invalid object storage prefix")
        );
        let style = if self.path_style {
            UrlStyle::Path
        } else {
            UrlStyle::VirtualHost
        };
        let origin = endpoint.origin().ascii_serialization();
        let bucket = Bucket::new(endpoint, style, self.bucket.clone(), self.region.clone())
            .map_err(|_| invalid())?;
        // 虚拟主机模式下检查带桶名的最终源，防止允许一个端点后放开它的所有子域。
        let url = bucket.base_url();
        let actual = url.origin().ascii_serialization();
        let trusted = allowed
            .split(',')
            .any(|s| s.trim().trim_end_matches('/') == actual);
        ensure!(url.domain().is_none_or(dns_name), invalid());
        if !trusted {
            ensure!(url.scheme() == "https", invalid());
            if let Some(domain) = url.domain() {
                ensure!(
                    domain.contains('.')
                        && !domain.ends_with(".localhost")
                        && !domain.ends_with(".local"),
                    invalid()
                );
            } else {
                let host = url.host_str().ok_or_else(invalid)?.trim_matches(['[', ']']);
                ensure!(host.parse().is_ok_and(public), invalid());
            }
        }
        self.endpoint = origin;
        Ok((bucket, trusted))
    }
}

#[derive(Clone)]
pub(crate) struct Storage {
    bucket: Bucket,
    credentials: Credentials,
    prefix: String,
    trusted: bool,
    category: &'static str,
}

impl Storage {
    pub(crate) fn new(target: Target, access_key_id: String, secret_access_key: String) -> R<Self> {
        Self::with_origins(target, access_key_id, secret_access_key, &allowed_origins())
    }

    fn with_origins(mut target: Target, key: String, secret: String, allowed: &str) -> R<Self> {
        let (bucket, trusted) = target.checked_bucket(allowed)?;
        ensure!(
            (1..=256).contains(&key.len())
                && key.bytes().all(|b| b.is_ascii_graphic() && b != b'/')
                && (1..=1024).contains(&secret.len())
                && secret.bytes().all(|b| b.is_ascii_graphic()),
            bad("invalid object storage credentials")
        );
        let mut prefix = target.prefix;
        if !prefix.is_empty() {
            prefix.push('/');
        }

        Ok(Self {
            bucket,
            credentials: Credentials::new(key, secret),
            prefix,
            trusted,
            category: "issue-attachments",
        })
    }

    pub(super) fn category(mut self, category: &'static str) -> Self {
        self.category = category;
        self
    }

    fn object(&self, id: &str) -> R<String> {
        ensure!(
            id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
            bad("invalid resource id")
        );
        Ok(format!("{}{}/{id}", self.prefix, self.category))
    }

    async fn client(&self, read_timeout: Duration) -> R<Client> {
        let url = self.bucket.base_url();
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(read_timeout)
            .timeout(Duration::from_secs(900));
        if let Some(host) = url.domain() {
            let port = url.port_or_known_default().ok_or_else(invalid)?;
            let addrs: Vec<_> = timeout(
                Duration::from_secs(5),
                tokio::net::lookup_host((host, port)),
            )
            .await
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())?
            .collect();
            ensure!(
                !addrs.is_empty() && (self.trusted || addrs.iter().all(|a| public(a.ip()))),
                unavailable()
            );
            builder = builder.resolve_to_addrs(host, &addrs);
        }
        if url.scheme() == "https" {
            let mut roots =
                rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            if self.trusted
                && let Some(path) = crate::config("S3_CA_FILE")
            {
                let pem = tokio::fs::read(path)
                    .await
                    .map_err(|_| blocked("object storage CA unavailable"))?;
                let mut count = 0;
                for ca in CertificateDer::pem_slice_iter(&pem) {
                    roots
                        .add(ca.map_err(|_| invalid())?)
                        .map_err(|_| invalid())?;
                    count += 1;
                }
                ensure!(count > 0, blocked("invalid object storage CA"));
            }
            let tls = rustls::ClientConfig::builder()
                .with_root_certificates(roots)
                .with_no_client_auth();
            builder = builder.use_preconfigured_tls(tls);
        }
        builder.build().map_err(|_| unavailable())
    }

    // reqwest 的错误可能包含完整签名地址，出站错误一律转换后再返回。
    async fn write(&self, id: &str, body: Body, size: u64) -> R<()> {
        let key = self.object(id)?;
        // PUT 返回首个响应头前可能要等整个文件上传完毕。
        let client = self.client(Duration::from_secs(900)).await?;
        let url = self
            .bucket
            .put_object(Some(&self.credentials), &key)
            .sign(SIGNATURE_TTL);
        let response = client
            .put(url)
            .header(CONTENT_LENGTH, size)
            .body(body)
            .send()
            .await
            .map_err(|_| unavailable())?;
        ensure!(response.status().is_success(), unavailable());
        Ok(())
    }

    pub(crate) async fn put(&self, id: &str, path: &Path, size: u64) -> R<()> {
        ensure!(size <= i64::MAX as u64, bad("invalid resource size"));
        let file = tokio::fs::File::open(path).await?;
        let meta = file.metadata().await?;
        ensure!(
            meta.is_file() && meta.len() == size,
            blocked("resource size mismatch")
        );
        self.write(id, Body::from(file), size).await
    }

    pub(crate) async fn get(
        &self,
        id: &str,
        size: u64,
    ) -> R<impl AsyncRead + Unpin + Send + 'static> {
        ensure!(size <= i64::MAX as u64, bad("invalid resource size"));
        let key = self.object(id)?;
        let client = self.client(Duration::from_secs(60)).await?;
        let url = self
            .bucket
            .get_object(Some(&self.credentials), &key)
            .sign(SIGNATURE_TTL);
        let response = client.get(url).send().await.map_err(|_| unavailable())?;
        ensure!(response.status() == StatusCode::OK, unavailable());
        ensure!(
            response.content_length().is_none_or(|n| n == size),
            Status::data_loss("resource size mismatch")
        );
        // 不信任服务端声明的长度。分块响应也在交给调用者前检查，避免超长内容流入本地卷。
        let mut remaining = size;
        let chunks = response
            .bytes_stream()
            .map(Some)
            .chain(tokio_stream::once(None))
            .filter_map(move |next| {
                let error = || io::Error::other("object storage read failed");
                match next {
                    Some(Ok(bytes)) if bytes.len() as u64 <= remaining => {
                        remaining -= bytes.len() as u64;
                        Some(Ok(bytes))
                    }
                    None if remaining == 0 => None,
                    _ => Some(Err(error())),
                }
            });
        Ok(StreamReader::new(chunks))
    }

    pub(crate) async fn delete(&self, id: &str) -> R<()> {
        let key = self.object(id)?;
        let client = self.client(Duration::from_secs(15)).await?;
        let url = self
            .bucket
            .delete_object(Some(&self.credentials), &key)
            .sign(SIGNATURE_TTL);
        let response = client.delete(url).send().await.map_err(|_| unavailable())?;
        ensure!(response.status().is_success(), unavailable());
        Ok(())
    }

    pub(crate) async fn probe(&self) -> R<()> {
        // 等待所有探测完成清理，避免某个前缀授权不足却保存成功。
        let (issues, assets, lfs) = tokio::join!(
            self.probe_category("issue-attachments"),
            self.probe_category("release-assets"),
            self.probe_category("lfs"),
        );
        issues.and(assets).and(lfs)
    }

    async fn probe_category(&self, category: &'static str) -> R<()> {
        // 用户取消等待时，仍要为已写入的临时对象保留独立的删除时间。
        let storage = self.clone().category(category);
        tokio::spawn(async move {
            let key = id();
            let value = id();
            let size = value.len() as u64;
            let check = timeout(Duration::from_secs(9), async {
                storage.write(&key, Body::from(value.clone()), size).await?;
                let mut reader = storage.get(&key, size).await?;
                let mut actual = Vec::new();
                reader
                    .read_to_end(&mut actual)
                    .await
                    .map_err(|_| unavailable())?;
                ensure!(actual == value.as_bytes(), unavailable());
                Ok(())
            })
            .await
            .map_err(|_| unavailable());
            timeout(Duration::from_secs(3), storage.delete(&key))
                .await
                .map_err(|_| unavailable())??;
            check?
        })
        .await
        .map_err(|_| unavailable())?
    }
}
