// [INPUT]: 隔离的服务、og、Git 客户端及回环 Webhook 接收器
// [OUTPUT]: 凭证、仓库导入导出、双向镜像、分支和投递游标的回归
// [POS]: 不依赖用户 Git 配置，不向外部系统发送数据
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;
use std::{
    io::{Read, Write},
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    time::{Duration, Instant},
};

struct Og<'a> {
    dir: &'a Path,
    host: &'a str,
    token: &'a str,
}

impl Og<'_> {
    fn invoke(&self, args: &[&str], success: bool) -> Vec<Value> {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_og"));
        for (key, _) in env::vars_os() {
            if key.to_string_lossy().starts_with("OPENGIT_") {
                cmd.env_remove(key);
            }
        }
        cmd.current_dir(self.dir)
            .env("HOME", self.dir)
            .env("OPENGIT_CONFIG_DIR", self.dir.join("config"))
            .env("OPENGIT_TOKEN", self.token)
            .env("OPENGIT_HOST", self.host)
            .env("OPENGIT_PLAINTEXT", "1")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_TERMINAL_PROMPT","0")
            .env("GIT_SSH_COMMAND","ssh -F /dev/null -i ./client -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=./known_hosts -o ConnectTimeout=5")
            .args(["--json", "-R", "alice/demo"])
            .args(args);
        let mut child = cmd
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(25);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() > deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("timeout {args:?}");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let output = child.wait_with_output().unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(!stdout.contains(self.token) && !stderr.contains(self.token));
        assert_eq!(
            output.status.success(),
            success,
            "{args:?} {stderr} {stdout}"
        );
        stdout
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }
    fn run(&self, args: &[&str]) -> Value {
        self.invoke(args, true).pop().unwrap()
    }
    fn reject(&self, args: &[&str]) {
        self.invoke(args, false);
    }
}

#[tokio::test]
async fn native_clone_and_key_revocation() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client, endpoints) = launch(&root.join("data"), true).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    og.run(&["repo", "create", "demo", "--add-readme"]);
    assert!(
        Command::new("ssh-keygen")
            .current_dir(root)
            .args(["-q", "-t", "ed25519", "-N", "", "-f", "client"])
            .status()
            .unwrap()
            .success()
    );
    let key = og.run(&["deploy-key", "add", "client.pub", "-t", "reader"]);
    let port = endpoints[1].rsplit_once(':').unwrap().1;
    og.run(&[
        "repo",
        "clone",
        "alice/demo",
        "clone",
        "--protocol",
        "ssh",
        "--port",
        port,
    ]);
    assert!(root.join("clone/README.md").exists());
    assert!(
        og.run(&["deploy-key", "list"])[0]["last_used"]
            .as_i64()
            .unwrap()
            > 0
    );
    og.run(&["deploy-key", "delete", key["id"].as_str().unwrap(), "--yes"]);
    og.reject(&[
        "repo",
        "clone",
        "alice/demo",
        "denied",
        "--protocol",
        "ssh",
        "--port",
        port,
    ]);
}

#[tokio::test]
async fn token_admin_and_changes() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    og.run(&["repo", "create", "demo", "--add-readme"]);
    assert_eq!(og.run(&["admin", "stats"])["repositories"], 1);
    assert_eq!(og.run(&["api", "Stats"])["repositories"], "1");
    og.reject(&["api", "MintToken"]);
    og.reject(&["api", "Git"]);
    fs::write(root.join("get.json"), r#"{"repo":"alice/demo"}"#).unwrap();
    assert_eq!(
        og.run(&["api", "GetRepository", "--input", "get.json"])["name"],
        "demo"
    );
    let created = og.run(&["auth", "token", "create", "reader", "-o", "token"]);
    assert!(created["token"].is_null());
    let key = fs::read_to_string(root.join("token")).unwrap();
    assert_eq!(
        fs::metadata(root.join("token"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let reader = Og {
        token: key.trim(),
        ..og
    };
    reader.run(&["repo", "view"]);
    reader.reject(&["branch", "create", "topic"]);
    og.reject(&["auth", "token", "create", "duplicate", "-o", "token"]);
    let rotated = og.run(&[
        "auth",
        "token",
        "rotate",
        created["id"].as_str().unwrap(),
        "-o",
        "new",
        "--yes",
    ]);
    reader.reject(&["repo", "view"]);
    og.run(&[
        "auth",
        "token",
        "revoke",
        rotated["id"].as_str().unwrap(),
        "--yes",
    ]);
    let start = og.run(&["branch", "create", "topic"]);
    let base = start["oid"].as_str().unwrap();
    fs::write(root.join("text"), "sample\n").unwrap();
    let args = [
        "commit",
        "create",
        "-b",
        "topic",
        "--expected",
        base,
        "-m",
        "test",
        "--put",
        "one=text",
        "--put",
        "two=text",
    ];
    let change = og.run(&args);
    let head = change["oid"].as_str().unwrap();
    og.reject(&args);
    assert_eq!(
        og.run(&["code", "file", "one", "--revision", "topic"])["data"],
        "sample\n"
    );
    assert!(
        og.run(&["compare", "main", "topic"])["data"]
            .as_str()
            .unwrap()
            .contains("two")
    );
    og.run(&["branch", "protect", "refs/heads/topic", "--deny-delete"]);
    let deletion = ["branch", "delete", "topic", "--expected", head, "--yes"];
    og.reject(&deletion);
    og.run(&["branch", "unprotect", "refs/heads/topic", "--yes"]);
    og.run(&deletion);
    og.run(&["branch", "restore", "refs/heads/topic", head]);
    og.run(&["mr", "create", "--head", "topic", "-t", "topic"]);
    og.run(&["mr", "preview", "1"]);
    assert_eq!(
        og.run(&["mr", "merge", "1", "--method", "ff"])["merged_oid"],
        head
    );
    og.run(&["admin", "verify"]);
    og.run(&["repo", "fork", "demo-copy"]);
    og.run(&["repo", "rename", "renamed"]);
}

#[tokio::test]
async fn mirror_export_and_import() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    let g = |args: &[&str]| git(root, &server.1, &token, args, true);
    g(&["init", "-b", "trunk", "source"]);
    g(&["-C", "source", "commit", "--allow-empty", "-m", "initial"]);
    g(&["-C", "source", "tag", "v1"]);
    let source = root.join("source");
    let upstream = source.to_str().unwrap();
    let result = og.run(&["repo", "import", upstream, "demo"]);
    assert_eq!(result["branch"], "trunk");
    let manifest = serde_json::json!([{"source":upstream,"name":"other"}]);
    fs::write(root.join("batch.json"), manifest.to_string()).unwrap();
    assert_eq!(
        og.run(&["repo", "import-batch", "batch.json"])[0]["name"],
        "other"
    );
    g(&["-C", "source", "commit", "--allow-empty", "-m", "next"]);
    let tip = g(&["-C", "source", "rev-parse", "HEAD"]);
    let pull = [
        "repo",
        "mirror",
        "pull",
        upstream,
        "--state",
        "pull.json",
        "--retries",
        "0",
    ];
    og.run(&pull);
    assert_eq!(og.run(&["commit", "view"])["oid"], tip);
    og.run(&["repo", "export", "saved.git"]);
    og.reject(&["repo", "export", "saved.git"]);
    assert_eq!(g(&["-C", "saved.git", "rev-parse", "HEAD"]), tip);
    assert_eq!(g(&["-C", "saved.git", "tag", "-l"]), "v1");
    og.run(&["issue", "create", "-t", "meta"]);
    og.run(&["repo", "export", "--metadata", "meta.jsonl"]);
    assert!(
        fs::read_to_string(root.join("meta.jsonl"))
            .unwrap()
            .contains("meta")
    );
    let target = root.join("target.git");
    let target = target.to_str().unwrap();
    g(&["init", "--bare", target]);
    og.run(&["repo", "mirror", "push", target, "--state", "push.json"]);
    assert_eq!(g(&["-C", target, "rev-parse", "trunk"]), tip);
    g(&["-C", "source", "reset", "--hard", "HEAD^"]);
    og.reject(&pull);
    assert_eq!(og.run(&["commit", "view"])["oid"], tip);
    assert_eq!(
        og.run(&["task-status", "pull.json"])["history"][1]["success"],
        false
    );
    og.reject(&["repo", "mirror", "pull", target, "--state", "pull.json"]);
    og.reject(&["repo", "import", "ext::example", "reject"]);
}

#[tokio::test]
async fn webhook_retry_and_resume() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    og.run(&["repo", "create", "demo"]);
    og.run(&["issue", "create", "-t", "warning"]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/events", listener.local_addr().unwrap());
    let handler = std::thread::spawn(move || {
        let mut deliveries = Vec::new();
        for code in ["503 Unavailable", "204 No Content", "204 No Content"] {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut input = BufReader::new(&stream);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(input.read_line(&mut headers).unwrap() > 0);
            }
            let headers = headers.to_ascii_lowercase();
            let header = |key: &str| {
                headers
                    .lines()
                    .find_map(|l| l.strip_prefix(key))
                    .unwrap()
                    .trim()
            };
            let size = header("content-length:").parse::<usize>().unwrap();
            let mut bytes = vec![0; size];
            input.read_exact(&mut bytes).unwrap();
            let event: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(
                header("x-opengit-event:"),
                event["action"].as_str().unwrap()
            );
            let signature = header("x-hub-signature-256:")
                .strip_prefix("sha256=")
                .unwrap();
            assert_eq!(signature.len(), 64);
            assert!(signature.bytes().all(|v| v.is_ascii_hexdigit()));
            deliveries.push((
                header("x-opengit-delivery:").to_owned(),
                signature.to_owned(),
                bytes,
            ));
            write!(
                stream,
                "HTTP/1.1 {code}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        }
        deliveries
    });
    fs::write(root.join("secret"), "test-webhook-only\n").unwrap();
    let request = [
        "webhook",
        &url,
        "--secret-file",
        "secret",
        "--once",
        "--state",
        "cursor.json",
        "--retries",
        "1",
    ];
    let results = og.invoke(&request, true);
    assert_eq!(results.len(), 2);
    assert_eq!(results[0]["success"], false);
    assert_eq!(results[1]["success"], true);
    let second = og.run(&request);
    assert_ne!(second["event"], results[1]["event"]);
    let history = og.run(&["task-status", "cursor.json"]);
    assert_eq!(history["after"], second["event"]);
    let deliveries = handler.join().unwrap();
    assert_eq!(deliveries[0], deliveries[1]);
    assert_ne!(deliveries[0].0, deliveries[2].0);
}
