// [INPUT]: 人工 S3 配置、独立回环 HTTP 服务与无效响应
// [OUTPUT]: 目标校验、私网策略、签名请求、单类资源探测清理、限长与错误脱敏回归
// [POS]: 只使用临时数据和进程内目标，不依赖云凭据或修改全局环境
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};

fn target(endpoint: &str) -> Target {
    Target {
        endpoint: endpoint.to_owned(),
        bucket: "private-files".into(),
        prefix: "photos/2027".into(),
        ..Target::default()
    }
}

fn store(target: Target, allowed: &str) -> R<Storage> {
    Storage::with_origins(target, "test-access".into(), "test-secret".into(), allowed)
}

#[test]
fn endpoint_and_addressing() {
    let mut config = target("https://S3.example.org:443/");
    let (bucket, trusted) = config.checked_bucket("").unwrap();
    assert_eq!(config.endpoint, "https://s3.example.org");
    assert_eq!(
        bucket.base_url().as_str(),
        "https://s3.example.org/private-files/"
    );
    assert!(!trusted);
    config.path_style = false;
    let (bucket, trusted) = config.checked_bucket("https://s3.example.org").unwrap();
    assert!(!trusted);
    assert_eq!(
        bucket.base_url().as_str(),
        "https://private-files.s3.example.org/"
    );
    assert!(
        config
            .checked_bucket("https://private-files.s3.example.org")
            .unwrap()
            .1
    );
    assert!(store(target("http://127.0.0.1:9042"), "http://127.0.0.1:9043").is_err());
    assert!(
        store(
            target("http://127.0.0.1:9042"),
            "https://example.com,http://127.0.0.1:9042"
        )
        .is_ok()
    );
    for endpoint in [
        "http://example.org",
        "https://127.0.0.1",
        "https://0x7f000001",
        "https://10.0.0.4",
        "https://[::1]",
        "https://[::ffff:127.0.0.1]",
        "https://localhost",
        "https://node.local",
        "https://169.254.169.254",
        "https://bad..host",
        "https://*.example.org",
        "https://s3.example.org:0",
        "https://user:pw@example.org",
        "https://s3.example.org?key=1",
        "https://s3.example.org/../",
        "https:other.example.org/?bad=://s3.example.org",
        "https://s3.example.org#x",
        "https://s3.example.org/suffix",
        "https://s3.example.org\\evil",
        "file:///tmp/test",
        "https://s3.example.org%40evil",
    ] {
        assert!(store(target(endpoint), "").is_err(), "{endpoint}");
    }
}

#[test]
fn bucket_key_and_credential_boundaries() {
    let config = target("https://s3.example.org");
    for bucket in [
        "",
        "a",
        "abc/../",
        "-foo",
        "a..b",
        "bad#host",
        "127.0.0.1",
        "UPPER",
        "b@host",
        "bad%2Fname",
    ] {
        assert!(
            store(
                Target {
                    bucket: bucket.into(),
                    ..config.clone()
                },
                ""
            )
            .is_err()
        );
    }
    for prefix in [
        "/tmp", "../", "x/..", "x/./y", "x//z", "x/", "a%2fb", "a\\b", "a#b", "a?b", "a:b",
    ] {
        assert!(
            store(
                Target {
                    prefix: prefix.into(),
                    ..config.clone()
                },
                ""
            )
            .is_err()
        );
    }
    for (key, secret) in [
        ("", "a"),
        ("a", ""),
        ("a\n", "test"),
        ("a", "test\n"),
        ("a/b", "test"),
    ] {
        assert!(Storage::with_origins(config.clone(), key.into(), secret.into(), "").is_err());
    }
    let storage = store(config, "").unwrap();
    assert!(storage.object("../x").is_err());
    let name = id();
    assert_eq!(
        storage.object(&name).unwrap(),
        format!("photos/2027/issue-attachments/{name}")
    );
}

async fn service() -> (Storage, TcpListener) {
    let srv = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", srv.local_addr().unwrap());
    (store(target(&origin), &origin).unwrap(), srv)
}

async fn request(srv: &TcpListener, method: &str) -> (TcpStream, String, Vec<u8>) {
    let (stream, _) = timeout(Duration::from_secs(4), srv.accept())
        .await
        .unwrap()
        .unwrap();
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).await.unwrap();
    let mut parts = line.split_whitespace();
    assert_eq!(parts.next(), Some(method));
    let (path, query) = parts.next().unwrap().split_once('?').unwrap();
    assert!(path.starts_with("/private-files/photos/2027/issue-attachments/"));
    assert!(query.contains("X-Amz-Signature=") && query.contains("X-Amz-Credential=test-access"));
    assert!(!query.contains("test-secret"));
    let mut len = 0;
    loop {
        let mut header = String::new();
        assert!(reader.read_line(&mut header).await.unwrap() > 0);
        if header == "\r\n" {
            break;
        }
        if let Some(n) = header.to_ascii_lowercase().strip_prefix("content-length: ") {
            len = n.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; len];
    reader.read_exact(&mut body).await.unwrap();
    (reader.into_inner(), path.to_owned(), body)
}

async fn reply(mut stream: TcpStream, status: &str, headers: &str, body: &[u8]) {
    stream
        .write_all(format!("HTTP/1.1 {status}\r\nConnection: close\r\n{headers}\r\n").as_bytes())
        .await
        .unwrap();
    stream.write_all(body).await.unwrap();
}

#[tokio::test]
async fn probe_compares_and_removes_exact_object() {
    for corrupt in [false, true] {
        let (storage, srv) = service().await;
        let server = async {
            let (conn, key, mut value) = request(&srv, "PUT").await;
            assert_eq!(value.len(), 32);
            reply(conn, "200 OK", "Content-Length: 0\r\n", b"").await;
            let (conn, read, _) = request(&srv, "GET").await;
            assert_eq!(key, read);
            if corrupt {
                value[0] ^= 1;
            }
            reply(conn, "200 OK", "Content-Length: 32\r\n", &value).await;
            let (conn, removed, _) = request(&srv, "DELETE").await;
            assert_eq!(key, removed);
            reply(conn, "204 No Content", "", b"").await;
        };
        let (result, ()) = tokio::join!(storage.probe_category("issue-attachments"), server);
        assert_eq!(result.is_err(), corrupt);
    }
}

#[tokio::test]
async fn reads_are_bounded_and_errors_redacted() {
    for (status, headers, body) in [
        ("302 Found", "Location: http://127.0.0.1:9\r\n", ""),
        ("403 Forbidden", "Content-Length: 11\r\n", "test-secret"),
        ("200 OK", "Content-Length: 4\r\n", "abcd"),
        (
            "200 OK",
            "Transfer-Encoding: chunked\r\n",
            "2\r\nab\r\n0\r\n\r\n",
        ),
        (
            "200 OK",
            "Transfer-Encoding: chunked\r\n",
            "4\r\nabcd\r\n0\r\n\r\n",
        ),
    ] {
        let (storage, srv) = service().await;
        let server = async {
            let (conn, _, _) = request(&srv, "GET").await;
            reply(conn, status, headers, body.as_bytes()).await;
        };
        let read = async {
            let mut data = Vec::new();
            let result: R<()> = async {
                let mut reader = storage.get(&id(), 3).await?;
                reader.read_to_end(&mut data).await?;
                R::Ok(())
            }
            .await;
            let msg = format!("{:?}", result.unwrap_err());
            assert!(
                data.len() <= 3
                    && !msg.contains("test-secret")
                    && !msg.contains("test-access")
                    && !msg.contains("X-Amz-")
            );
        };
        tokio::join!(read, server);
    }
}

#[tokio::test]
async fn file_stream_keeps_declared_size_and_octets() {
    let (storage, srv) = service().await;
    let path = tempfile::NamedTempFile::new().unwrap();
    let contents: Vec<_> = (0..=255u8).cycle().take(131_075).collect();
    tokio::fs::write(path.path(), &contents).await.unwrap();
    let name = id();
    let size = contents.len() as u64;
    assert!(storage.put(&name, path.path(), size - 1).await.is_err());
    let server = async {
        let (conn, key, body) = request(&srv, "PUT").await;
        assert!(key.ends_with(&name));
        assert_eq!(body, contents);
        reply(conn, "200 OK", "Content-Length: 0\r\n", b"").await;
    };
    let (result, ()) = tokio::join!(storage.put(&name, path.path(), size), server);
    result.unwrap();
}
