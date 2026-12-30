// [INPUT]: 独立 Git 或指标监听器、可选证书和 HTTP Basic 凭证
// [OUTPUT]: Smart HTTP 引用公告、无状态 pack 请求、Git LFS 传输和 Prometheus 文本
// [POS]: HTTP 层只解析协议，仓库访问和内嵌 Git 会话由核心负责，指标仅走独立监听器
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod lfs;

use async_compression::tokio::bufread::GzipDecoder;
use axum::{
    Router,
    body::{Body, Bytes},
    extract::{ConnectInfo, Request, State},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use axum_server::tls_rustls::{RustlsConfig, from_tcp_rustls};
use base64::{Engine, engine::general_purpose::STANDARD};
use opengit_core::{Access, App, Protocol, pack, repository_path};
use tokio::{io::AsyncRead, net::TcpListener};
use tokio_stream::StreamExt;
use tokio_util::io::StreamReader;

pub async fn serve(
    listener: TcpListener,
    app: App,
    tls: Option<(Vec<u8>, Vec<u8>)>,
) -> anyhow::Result<()> {
    let service = Router::new()
        .fallback(git)
        .layer(axum::Extension(lfs::Scheme(if tls.is_some() {
            "https"
        } else {
            "http"
        })))
        .with_state(app)
        .into_make_service_with_connect_info::<std::net::SocketAddr>();
    if let Some((cert, key)) = tls {
        let config = RustlsConfig::from_pem(cert, key).await?;
        from_tcp_rustls(listener.into_std()?, config)?
            .serve(service)
            .await?;
    } else {
        anyhow::ensure!(
            listener.local_addr()?.ip().is_loopback(),
            "Git HTTP requires TLS outside loopback"
        );
        axum::serve(listener, service).await?;
    }
    Ok(())
}

/// Serve the aggregate Prometheus endpoint on a dedicated listener. Keeping
/// this listener separate from Git HTTP lets Kubernetes expose it as an
/// internal ClusterIP without adding `/metrics` to the public Git NodePort.
pub async fn serve_metrics(
    listener: TcpListener,
    app: App,
    tls: Option<(Vec<u8>, Vec<u8>)>,
) -> anyhow::Result<()> {
    let service = Router::new()
        .route("/metrics", get(metrics))
        .with_state(app)
        .into_make_service_with_connect_info::<std::net::SocketAddr>();
    if let Some((cert, key)) = tls {
        let config = RustlsConfig::from_pem(cert, key).await?;
        from_tcp_rustls(listener.into_std()?, config)?
            .serve(service)
            .await?;
    } else {
        anyhow::ensure!(
            listener.local_addr()?.ip().is_loopback(),
            "metrics HTTP requires TLS outside loopback"
        );
        axum::serve(listener, service).await?;
    }
    Ok(())
}

async fn metrics(
    State(app): State<App>,
    ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>,
    req: Request,
) -> Response {
    if !app.allow_peer(addr.ip()) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    if req.method() != Method::GET {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    match app.monitoring().await {
        Ok(snapshot) => (
            [(
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            )],
            Body::from(opengit_core::prometheus(&snapshot)),
        )
            .into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "metrics unavailable\n").into_response(),
    }
}

fn credentials(request: &Request) -> Option<Access> {
    let (scheme, value) = request
        .headers()
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let pair = String::from_utf8(STANDARD.decode(value).ok()?).ok()?;
    let (login, token) = pair.split_once(':')?;
    Some(Access::basic(login.into(), token))
}
fn challenge() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(header::WWW_AUTHENTICATE, "Basic realm=\"OpenGit\"")],
    )
        .into_response()
}

async fn git(
    State(app): State<App>,
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<std::net::SocketAddr>,
    req: Request,
) -> Response {
    if !app.allow_peer(addr.ip()) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    if req.uri().path().contains("/info/lfs/") {
        return lfs::handle(&app, req).await;
    }
    let uri = req.uri();
    let (path, service, protocol) = if req.method() == Method::GET
        && let Some(path) = uri.path().strip_suffix("/info/refs")
        && let Some(service) = uri.query().and_then(|q| q.strip_prefix("service="))
    {
        (path, service, Protocol::Advertise)
    } else if req.method() == Method::POST
        && uri.query().is_none()
        && let Some((path, service)) = uri.path().rsplit_once('/')
    {
        (path, service, Protocol::Http)
    } else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let (Some(repo), "git-upload-pack" | "git-receive-pack") = (repository_path(path), service)
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let push = service == "git-receive-pack";
    let supplied = credentials(&req);
    if push && supplied.is_none() {
        return challenge();
    }
    let anonymous = supplied.is_none();
    let access = supplied.unwrap_or_else(Access::anonymous);
    let discovery = protocol == Protocol::Advertise;
    let v2 = !push
        && req
            .headers()
            .get("git-protocol")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.split(':').any(|v| v == "version=2"));
    let protocol = if !v2 {
        protocol
    } else if discovery {
        Protocol::AdvertiseV2
    } else {
        Protocol::HttpV2
    };
    let kind = if discovery { "advertisement" } else { "result" };
    let content_type = format!("application/x-{service}-{kind}");
    let banner = format!("# service={service}\n");
    let input: Box<dyn AsyncRead + Unpin + Send> = if discovery {
        Box::new(tokio::io::empty())
    } else {
        if !req
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v == format!("application/x-{service}-request").as_str())
        {
            return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
        }
        let gzip = match req
            .headers()
            .get(header::CONTENT_ENCODING)
            .map(|v| v.as_bytes())
        {
            Some(b"gzip") if !push => true,
            None | Some(b"identity") => false,
            _ => return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response(),
        };
        let body = req
            .into_body()
            .into_data_stream()
            .map(|part| part.map_err(std::io::Error::other));
        let reader = StreamReader::new(body);
        if gzip {
            Box::new(GzipDecoder::new(reader))
        } else {
            Box::new(reader)
        }
    };
    let output = match pack(&app, access, repo, push, protocol, input).await {
        Ok(stream) => stream,
        Err(e) => {
            return match e.code() {
                tonic::Code::Unauthenticated => challenge(),
                tonic::Code::PermissionDenied => StatusCode::FORBIDDEN.into_response(),
                tonic::Code::NotFound if anonymous => challenge(),
                tonic::Code::NotFound => StatusCode::NOT_FOUND.into_response(),
                tonic::Code::FailedPrecondition => StatusCode::CONFLICT.into_response(),
                tonic::Code::ResourceExhausted => StatusCode::SERVICE_UNAVAILABLE.into_response(),
                _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            };
        }
    };
    // Git v0 公告先发送服务名和 flush，后续请求只发送 Git 数据。
    let prefix = (discovery && !v2)
        .then(|| Ok(Bytes::from(format!("{:04x}{banner}0000", banner.len() + 4))));
    let chunks = output.map(|frame| {
        frame
            .map(|f| Bytes::from(f.data))
            .map_err(std::io::Error::other)
    });
    let response = Body::from_stream(tokio_stream::iter(prefix).chain(chunks));
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
        response,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::TcpStream,
        time::{Duration, timeout},
    };

    #[tokio::test]
    async fn metrics_endpoint_is_public_fixed_format_and_has_no_user_labels() {
        let root = tempfile::tempdir().unwrap();
        let app = App::open(root.path()).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(serve_metrics(listener, app, None));

        let mut stream = TcpStream::connect(address).await.unwrap();
        stream
            .write_all(b"GET /metrics HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut headers = String::new();
        timeout(Duration::from_secs(5), async {
            while !headers.ends_with("\r\n\r\n") {
                reader.read_line(&mut headers).await.unwrap();
            }
        })
        .await
        .unwrap();
        assert!(headers.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(headers.contains("content-type: text/plain; version=0.0.4; charset=utf-8\r\n"));
        let length = headers
            .lines()
            .find_map(|line| {
                let (key, value) = line.split_once(':')?;
                key.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().unwrap())
            })
            .unwrap();
        let mut body = vec![0; length];
        reader.read_exact(&mut body).await.unwrap();
        let body = String::from_utf8(body).unwrap();
        assert!(body.contains("# TYPE opengit_requests_total counter\n"));
        assert!(body.contains("opengit_volume_available_bytes "));
        assert!(!body.contains('{'));
        assert!(!body.contains("authorization"));

        server.abort();
    }
}
