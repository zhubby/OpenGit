// [INPUT]: 空 PATH 服务进程、真实 og、隔离数据目录与回环 OTLP 接收器
// [OUTPUT]: 指标格式、文件原子替换、权限、拒收与无凭据转发回归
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

#[tokio::test]
async fn export_monitoring() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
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
