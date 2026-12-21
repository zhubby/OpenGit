// [INPUT]: 仓库管理员提交的 URL、实例额外允许的源、私有 CA 和每次投递时解析出的 IP
// [OUTPUT]: 规范化地址与固定到已检查地址的无代理、无重定向 HTTP 客户端
// [POS]: 服务端所有 Webhook 出站连接的唯一入口，DNS 查询在写事务之外
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use reqwest::{Client, Url, redirect::Policy};
use rustls::pki_types::{CertificateDer, pem::PemObject};
use std::net::IpAddr;

// 默认只允许公网单播，排除保留、过渡、文档及云平台特殊地址。
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
                | [168, 63, 129, 16]
        ),
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xff)
                )
        }
    }
}

fn parse(value: &str, allowed: &str) -> R<(Url, bool)> {
    let invalid = || bad("invalid or disallowed webhook target");
    let authority = value
        .split_once("://")
        .and_then(|(_, rest)| rest.split('/').next())
        .ok_or_else(invalid)?;
    ensure!(
        !authority.is_empty()
            && !authority.contains('@')
            && value.len() <= 2048
            && !value
                .chars()
                .any(|v| v.is_whitespace() || v.is_control() || matches!(v, '\\' | '?' | '#')),
        invalid()
    );
    let url = Url::parse(value).map_err(|_| invalid())?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.port() != Some(0)
            && url.as_str().len() <= 2048,
        invalid()
    );
    let origin = url.origin().ascii_serialization();
    let trusted = allowed
        .split(',')
        .any(|v| v.trim().trim_end_matches('/') == origin);
    let host = url.host_str().ok_or_else(invalid)?.trim_matches(['[', ']']);
    let ip = host.parse::<IpAddr>().ok();
    ensure!(
        url.scheme() == "https"
            || (trusted && url.scheme() == "http" && ip.is_some_and(|ip| ip.is_loopback())),
        invalid()
    );
    if !trusted {
        let domain = host.trim_end_matches('.');
        ensure!(
            ip.is_none_or(public)
                && domain != "localhost"
                && !domain.ends_with(".localhost")
                && !domain.ends_with(".local")
                && (ip.is_some() || domain.contains('.')),
            invalid()
        );
    }
    Ok((url, trusted))
}

fn allowed_origins() -> String {
    crate::config("WEBHOOK_ALLOWED_ORIGINS")
        .and_then(|v| v.into_string().ok())
        .unwrap_or_default()
}

pub(crate) fn validate(value: &str) -> R<String> {
    Ok(parse(value, &allowed_origins())?.0.into())
}

pub(crate) async fn client(value: &str) -> Result<(Client, Url), &'static str> {
    let (url, trusted) = parse(value, &allowed_origins()).map_err(|_| "target_blocked")?;
    let mut builder = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15));
    if url.scheme() == "https" {
        // 离线镜像不依赖系统证书包。实例补充的私有根只对明确允许的源生效。
        let mut roots =
            rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        if trusted && let Some(path) = crate::config("WEBHOOK_CA_FILE") {
            let pem = tokio::fs::read(path).await.map_err(|_| "ca_unavailable")?;
            let ca = CertificateDer::from_pem_slice(&pem).map_err(|_| "ca_invalid")?;
            roots.add(ca).map_err(|_| "ca_invalid")?;
        }
        let tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        builder = builder.use_preconfigured_tls(tls);
    }
    if let Some(domain) = url.domain() {
        let addresses: Vec<_> =
            tokio::net::lookup_host((domain, url.port_or_known_default().ok_or("target_blocked")?))
                .await
                .map_err(|_| "dns_failed")?
                .collect();
        if addresses.is_empty() {
            return Err("dns_failed");
        }
        if !trusted && addresses.iter().any(|addr| !public(addr.ip())) {
            return Err("target_blocked");
        }
        // 仍以原域名验证 TLS，禁止在检查后重复解析。
        builder = builder.resolve_to_addrs(domain, &addresses);
    }
    Ok((builder.build().map_err(|_| "client_failed")?, url))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_https_and_explicit_origin_only() {
        for target in [
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://[::ffff:127.0.0.1]/",
            "https://[fe80::1]/",
            "https://[fd00::1]/",
            "https://10.0.0.1/",
            "https://169.254.169.254/",
            "https://localhost./",
            "https://100.64.1.1/",
            "https://0x7f000001/",
            "https://internal/",
            "http://example.org",
            "https://u@example.org/",
            "https://example.org/?key=x",
            "https://example.org/#abc",
        ] {
            assert!(parse(target, "").is_err(), "{target}");
        }
        let origins = "http://127.0.0.1:8100,https://ci.internal:8443";
        assert!(parse("http://127.0.0.1:8100/build", origins).is_ok());
        assert!(parse("http://127.0.0.1:8101/build", origins).is_err());
        assert!(parse("https://ci.internal:8443/build", origins).unwrap().1);
        assert!(!parse("https://ci.example.org/build", origins).unwrap().1);
        assert!(parse("http://10.0.0.1/", "http://10.0.0.1").is_err());
    }
}
