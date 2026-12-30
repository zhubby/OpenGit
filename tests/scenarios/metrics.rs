// [INPUT]: 空 PATH 服务进程、真实 og、隔离数据目录、独立 HTTP 与 TLS 监听器和回环 OTLP 接收器
// [OUTPUT]: 指标格式、监听隔离、错误脱敏、文件原子替换、权限、拒收与无凭据转发回归
// [POS]: 使用 SQLite 或独立 PostgreSQL，只访问本机测试地址
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;
use std::{
    io::{ErrorKind, Read, Write},
    net::TcpListener,
    os::unix::fs::{PermissionsExt, symlink},
    time::{Duration, Instant},
};

fn receive(listener: TcpListener, response: String) -> (String, String) {
    let start = Instant::now();
    let mut stream = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                assert!(start.elapsed() < Duration::from_secs(10));
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) => panic!("{e}"),
        }
    };
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(&stream);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert!(reader.read_line(&mut headers).unwrap() > 0);
    }
    let length: usize = headers
        .lines()
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse().unwrap())
        })
        .unwrap();
    let mut data = vec![0; length];
    reader.read_exact(&mut data).unwrap();
    stream.write_all(response.as_bytes()).unwrap();
    (headers, String::from_utf8(data).unwrap())
}

fn scrape(url: &str, method: &str, ca: Option<&Path>, status: u16) -> String {
    let mut command = Command::new("curl");
    command.args([
        "-q",
        "--noproxy",
        "*",
        "-siS",
        "--http1.1",
        "--max-time",
        "10",
        "-X",
        method,
    ]);
    if let Some(ca) = ca {
        command.arg("--cacert").arg(ca);
    }
    let output = command.arg(url).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8(output.stdout).unwrap();
    let (headers, body) = text.split_once("\r\n\r\n").unwrap();
    assert!(
        headers.starts_with(&format!("HTTP/1.1 {status} ")),
        "{headers}"
    );
    if status == 200 {
        let headers = headers.to_ascii_lowercase();
        assert!(headers.contains("content-type: text/plain; version=0.0.4; charset=utf-8"));
        assert!(headers.contains("cache-control: no-store"));
        assert!(body.ends_with('\n'));
    }
    body.to_string()
}

#[tokio::test]
async fn listener_is_opt_in_and_remote_requires_tls() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("data");
    let (server, _, addresses) = launch(&data, false).await;
    assert!(addresses.is_empty());
    drop(server);
    let mut cmd = Command::new(SERVER);
    cmd.env("OPENGIT_DATA", &data)
        .env("OPENGIT_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_METRICS_LISTEN", "0.0.0.0:0")
        .env_remove("OPENGIT_CERT")
        .env_remove("OPENGIT_KEY")
        .stdout(Stdio::piped());
    let mut plain = Server(cmd.spawn().unwrap(), String::new());
    let mut ready = String::new();
    BufReader::new(plain.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    assert!(ready.is_empty());
    assert!(!plain.0.wait().unwrap().success());

    let tls = root.join("tls");
    assert!(
        Command::new("sh")
            .arg("deploy/init-local.sh")
            .arg(&tls)
            .status()
            .unwrap()
            .success()
    );
    let mut server = Server(
        cmd.env("OPENGIT_METRICS_LISTEN", "127.0.0.1:0")
            .env("OPENGIT_CERT", tls.join("tls.crt"))
            .env("OPENGIT_KEY", tls.join("tls.key"))
            .spawn()
            .unwrap(),
        String::new(),
    );
    BufReader::new(server.0.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let address = ready
        .split_whitespace()
        .find_map(|p| p.strip_prefix("metrics="))
        .unwrap();
    let url = format!("https://{address}/metrics");
    let ca = tls.join("ca.crt");
    assert!(scrape(&url, "GET", Some(&ca), 200).contains("opengit_lfs_storage_bytes 0\n"));
    if data.join("meta.db").exists() {
        rusqlite::Connection::open(data.join("meta.db"))
            .unwrap()
            .execute_batch("ALTER TABLE lfs_objects RENAME TO unavailable_lfs")
            .unwrap();
        assert_eq!(scrape(&url, "GET", Some(&ca), 503), "metrics unavailable\n");
    }
}

#[tokio::test]
async fn export_monitoring() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let mut cmd = Command::new(SERVER);
    cmd.env("OPENGIT_GIT_HTTP_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_METRICS_LISTEN", "127.0.0.1:0");
    let (server, mut c, addresses) = spawn_server(&root.join("data"), cmd).await;
    let [git, metrics] = addresses.as_slice() else {
        panic!("expected Git and metrics")
    };
    let url = format!("http://{metrics}/metrics");
    scrape(&format!("http://{git}/metrics"), "GET", None, 404);
    scrape(
        &format!("http://{metrics}/demo.git/info/refs?service=git-upload-pack"),
        "GET",
        None,
        404,
    );
    scrape(&url, "POST", None, 405);
    let empty = scrape(&url, "GET", None, 200);
    assert_eq!(empty.matches("# TYPE opengit_").count(), 23);
    assert!(empty.contains("opengit_requests_total 0\n"));
    assert!(!empty.contains("opengit_verify_last_"));
    for sample in [
        "opengit_import_tasks{state=\"queued\"} 0",
        "opengit_webhook_deliveries{state=\"pending\"} 0",
        "opengit_merge_queue_entries{state=\"backoff\"} 0",
        "opengit_lfs_objects 0",
        "opengit_lfs_storage_bytes 0",
    ] {
        assert!(empty.lines().any(|line| line == sample), "{sample}");
    }
    let admin = activate(&mut c).await;
    let denied = invite(&mut c, &admin).await;
    let repo = upkeep::create(&mut c, &admin, "internal").await;
    let run = |token: &str, args: &[&str], success: bool| {
        let output = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(root)
            .env("OPENGIT_CONFIG_DIR", root.join("config"))
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_TOKEN", token)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["admin", "metrics"])
            .args(args)
            .output()
            .unwrap();
        let err = String::from_utf8(output.stderr).unwrap();
        let out = String::from_utf8(output.stdout).unwrap();
        for secret in [token, &repo, "alice", "internal", "private-marker"] {
            assert!(!out.contains(secret) && !err.contains(secret));
        }
        assert_eq!(output.status.success(), success, "{err}");
        (out, err)
    };
    let first = call!(c, &admin, get_monitoring, Empty {});
    assert!(first.started_unix_nano > 0 && first.sampled_unix_nano > first.started_unix_nano);
    let text = run(&admin, &[], true).0;
    assert!(text.contains("# TYPE opengit_requests_total counter\n"));
    assert!(text.contains("# TYPE opengit_request_duration_p95_seconds gauge\n"));
    assert!(text.contains("opengit_volume_available_bytes ") && text.ends_with('\n'));
    assert!(!text.contains("opengit_verify_last_"));
    let path = root.join("out.prom");
    fs::write(&path, "existing").unwrap();
    let mut old = fs::File::open(&path).unwrap();
    let args = ["--output", "out.prom"];
    run(&denied, &args, false);
    assert_eq!(fs::read_to_string(&path).unwrap(), "existing");
    call!(
        c,
        &admin,
        run_maintenance,
        MaintenanceRequest {
            repo: repo.clone(),
            gc: false
        }
    );
    assert!(run(&admin, &args, true).0.is_empty());
    let mut previous = String::new();
    old.read_to_string(&mut previous).unwrap();
    assert_eq!(previous, "existing");
    let current = fs::read_to_string(&path).unwrap();
    assert!(current.contains("opengit_verify_last_completed 1\n"));
    assert!(!current.contains(&repo));
    assert!(!current.contains("opengit_import_tasks"));
    let live = scrape(&url, "GET", None, 200);
    assert!(live.contains("opengit_verify_last_completed 1\n"));
    for secret in [&admin, &repo, &denied, "alice", "internal", SECRET] {
        assert!(!live.contains(secret));
    }
    let count = |text: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix("opengit_requests_total "))
            .unwrap()
            .parse::<u64>()
            .unwrap()
    };
    assert!(count(&live) > 0);
    assert_eq!(count(&live), count(&scrape(&url, "GET", None, 200)));
    assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
    symlink(&path, root.join("link.prom")).unwrap();
    run(&admin, &["--output", "link.prom"], false);
    assert_eq!(fs::read_to_string(&path).unwrap(), current);
    run(&admin, &["--json"], false);
    for url in [
        "http://remote.invalid/v1/metrics",
        "http://127.0.0.1/v1/metrics?private-marker",
        "https://private-marker@127.0.0.1/v1/metrics",
    ] {
        run(&admin, &["--otlp-endpoint", url], false);
    }
    let destination = TcpListener::bind("127.0.0.1:0").unwrap();
    destination.set_nonblocking(true).unwrap();
    let url = format!("http://{}/v1/metrics", destination.local_addr().unwrap());
    let otlp = ["--otlp-endpoint", &url, "--instance", "trial"];
    run(&denied, &otlp, false);
    assert_eq!(
        destination.accept().unwrap_err().kind(),
        ErrorKind::WouldBlock
    );
    for (status, data, success) in [
        ("200 OK", "{}", true),
        (
            "200 OK",
            r#"{"partialSuccess":{"rejectedDataPoints":"1","errorMessage":"private-marker"}}"#,
            false,
        ),
        ("200 OK", "private-marker", false),
        ("307 Temporary Redirect", "", false),
    ] {
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nLocation: {url}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
            data.len()
        );
        let listener = destination.try_clone().unwrap();
        let worker = std::thread::spawn(move || receive(listener, response));
        let (out, err) = run(&admin, &otlp, success);
        assert!(out.is_empty());
        if status.starts_with("307") {
            assert!(err.contains("307"));
            assert_eq!(
                destination.accept().unwrap_err().kind(),
                ErrorKind::WouldBlock
            );
        }
        if data.contains("partialSuccess") {
            assert!(err.contains("拒收"));
        }
        let (headers, raw) = worker.join().unwrap();
        assert!(headers.starts_with("POST /v1/metrics HTTP/1.1\r\n"));
        let headers = headers.to_ascii_lowercase();
        assert!(headers.contains("content-type: application/json"));
        assert!(!headers.contains("authorization"));
        for secret in [&admin, &repo, "alice", "internal", &server.1] {
            assert!(!raw.contains(secret));
        }
        let payload: Value = serde_json::from_str(&raw).unwrap();
        let resource = &payload["resourceMetrics"][0];
        assert_eq!(
            resource["resource"]["attributes"][1]["value"]["stringValue"],
            "trial"
        );
        let metrics = resource["scopeMetrics"][0]["metrics"].as_array().unwrap();
        let find = |name: &str| metrics.iter().find(|m| m["name"] == name).unwrap();
        let sum = &find("opengit_requests_total")["sum"];
        assert_eq!(sum["isMonotonic"], true);
        assert_eq!(sum["aggregationTemporality"], 2);
        let point = &sum["dataPoints"][0];
        assert_eq!(
            point["startTimeUnixNano"],
            first.started_unix_nano.to_string()
        );
        assert!(
            point["timeUnixNano"]
                .as_str()
                .unwrap()
                .parse::<u64>()
                .unwrap()
                > first.sampled_unix_nano
        );
        assert!(point["asInt"].as_str().unwrap().parse::<u64>().unwrap() > first.requests);
        assert_eq!(
            find("opengit_verify_last_completed")["gauge"]["dataPoints"][0]["asInt"],
            "1"
        );
        assert!(
            find("opengit_request_duration_p95_seconds")["gauge"]["dataPoints"][0]["asDouble"]
                .is_number()
        );
    }
}
