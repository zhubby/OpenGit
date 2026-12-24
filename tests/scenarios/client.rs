// [INPUT]: 隔离的服务、og、Git 客户端及回环 Webhook 接收器
// [OUTPUT]: 密钥轮换、叠加规则、导入快照、抢写冲突与并发重试、双向镜像、项目迭代、个人搜索、分支和投递游标的回归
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
    fn output(&self, args: &[&str], success: bool) -> (String, String) {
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
            .args(["-R", "alice/demo"])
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
        (stdout, stderr)
    }
    fn invoke(&self, args: &[&str], success: bool) -> Vec<Value> {
        let (stdout, _) = self.output(&[&["--json"][..], args].concat(), success);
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
    let old = key["id"].as_str().unwrap();
    og.reject(&["deploy-key", "rotate", old, "client.pub", "--yes"]);
    assert_eq!(og.run(&["deploy-key", "list"])[0]["id"], old);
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
    assert!(
        Command::new("ssh-keygen")
            .current_dir(root)
            .args(["-q", "-t", "ed25519", "-N", "", "-f", "next"])
            .status()
            .unwrap()
            .success()
    );
    let replacement = og.run(&["deploy-key", "rotate", old, "next.pub", "--yes"]);
    assert_ne!(replacement["id"], old);
    assert_eq!(replacement["writable"], false);
    assert_eq!(replacement["title"], "reader");
    assert_eq!(og.run(&["deploy-key", "list"]).as_array().unwrap().len(), 1);
    og.reject(&[
        "repo",
        "clone",
        "alice/demo",
        "old-key",
        "--protocol",
        "ssh",
        "--port",
        port,
    ]);
    fs::rename(root.join("next"), root.join("client")).unwrap();
    fs::rename(root.join("next.pub"), root.join("client.pub")).unwrap();
    og.run(&[
        "repo",
        "clone",
        "alice/demo",
        "new-key",
        "--protocol",
        "ssh",
        "--port",
        port,
    ]);
    og.run(&[
        "deploy-key",
        "delete",
        replacement["id"].as_str().unwrap(),
        "--yes",
    ]);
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
    og.run(&[
        "branch",
        "protect",
        "refs/heads/t*",
        "--approvals",
        "2",
        "--push-allow",
        "bob",
    ]);
    let active = og.run(&["branch", "policy", "topic"]);
    assert_eq!(active["matching"].as_array().unwrap().len(), 2);
    assert_eq!(active["push_access"], false);
    assert_eq!(active["approvals"], 2);
    assert_eq!(active["require_mr"], true);
    assert_eq!(active["deny_delete"], true);
    og.reject(&["branch", "policy", "refs/opengit/mr/1"]);
    assert_eq!(og.run(&["branch", "policy", "main"])["deny_force"], true);
    og.run(&["branch", "unprotect", "refs/heads/t*", "--yes"]);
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
    // 预检不建仓。更换来源内容、目标名称、默认分支都不能隐式复用原确认。
    let preview = [
        "repo",
        "import",
        upstream,
        "checked",
        "--state",
        "checked.json",
    ];
    let dry = [&preview[..], &["--dry-run"]].concat();
    let snapshot = og.run(&dry);
    assert_eq!(snapshot["snapshot"]["branch"], "trunk");
    assert_eq!(snapshot["snapshot"]["refs"].as_object().unwrap().len(), 2);
    og.reject(&["repo", "view", "checked"]);
    let state = fs::read_to_string(root.join("checked.json")).unwrap();
    assert!(!state.contains(&token) && !state.contains(upstream));
    g(&["-C", "source", "branch", "feature/slash"]);
    og.reject(&preview);
    og.reject(&["repo", "view", "checked"]);
    let refreshed = og.run(&dry);
    assert_ne!(
        refreshed["snapshot"]["digest"],
        snapshot["snapshot"]["digest"]
    );
    let checked = og.run(&preview);
    assert_eq!(og.run(&preview)["id"], checked["id"]);
    og.reject(&dry);
    og.reject(&[
        "repo",
        "import",
        upstream,
        "different",
        "--state",
        "checked.json",
    ]);
    g(&["-C", "source", "branch", "-D", "feature/slash"]);
    g(&["-C", "source", "tag", "extra"]);
    let checked_url = format!("opengit://{}/alice/checked", server.1);
    g(&["-C", "source", "push", &checked_url, "refs/tags/extra"]);
    og.reject(&preview);
    assert!(g(&["ls-remote", &checked_url]).contains("refs/tags/extra"));
    g(&["-C", "source", "tag", "-d", "extra"]);
    // Git 接受指向树的 notes 引用，OpenGit 只允许它指向提交。
    // 在建仓后的原子推送阶段失败，不依赖网络中断或计时。
    let url = format!("opengit://{}/alice/demo", server.1);
    g(&[
        "-C",
        "source",
        "update-ref",
        "refs/notes/bad",
        "HEAD^{tree}",
    ]);
    og.reject(&["repo", "import", upstream, "demo"]);
    let created = og.run(&["repo", "view"]);
    assert_eq!(created["branch"], "trunk");
    assert!(g(&["ls-remote", &url]).is_empty());
    g(&["-C", "source", "update-ref", "-d", "refs/notes/bad"]);
    let resumed = og.run(&["repo", "import", "--resume", upstream, "demo"]);
    assert_eq!(resumed["id"], created["id"]);
    assert_eq!(
        og.run(&["commit", "view"])["oid"],
        g(&["-C", "source", "rev-parse", "HEAD"])
    );
    // 在空仓检查与推送之间插入元数据修改或独立标签推送。
    // 直接发出客户端已准备好的 Git 命令，避免客户端预检掩盖服务端遗漏。
    let race = format!("opengit://{}/alice/race", server.1);
    let reject_stale_push = |repo: &Value| {
        let option = format!("opengit.import-empty={}", repo["version"]);
        git(
            root,
            &server.1,
            &token,
            &[
                "-C", "source", "push", "--atomic", "-o", &option, &race, "trunk",
            ],
            false,
        );
    };
    let before = og.run(&["repo", "create", "race", "--default-branch", "trunk"]);
    assert!(g(&["ls-remote", &race]).is_empty());
    let after = og.run(&["repo", "edit", "alice/race", "-d", "changed"]);
    assert_ne!(before["version"], after["version"]);
    reject_stale_push(&before);
    assert!(g(&["ls-remote", &race]).is_empty());
    g(&["-C", "source", "push", &race, "refs/tags/v1"]);
    reject_stale_push(&after);
    assert_eq!(
        g(&["ls-remote", &race]),
        format!("{}\trefs/tags/v1", g(&["-C", "source", "rev-parse", "v1"]))
    );
    og.reject(&["repo", "import", "--resume", upstream, "alice/race"]);
    // 即使只有新增标签，重试也不能修改已完成首次推送的仓库。
    g(&["-C", "source", "tag", "new"]);
    og.reject(&["repo", "import", "--resume", upstream, "alice/demo"]);
    assert!(g(&["ls-remote", &url, "refs/tags/new"]).is_empty());
    g(&["-C", "source", "tag", "-d", "new"]);
    og.run(&["repo", "create", "mismatch"]);
    og.reject(&["repo", "import", "--resume", upstream, "alice/mismatch"]);
    og.run(&[
        "repo",
        "create",
        "internal",
        "--default-branch",
        "trunk",
        "--internal",
    ]);
    og.reject(&["repo", "import", "--resume", upstream, "alice/internal"]);
    let empty = og.run(&["repo", "create", "pending", "--default-branch", "trunk"]);
    let manifest = serde_json::json!([
        {"source":upstream,"name":"other"},
        {"source":upstream,"name":"alice/pending","resume":true}
    ]);
    fs::write(root.join("batch.json"), manifest.to_string()).unwrap();
    let batch = og.run(&["repo", "import-batch", "batch.json"]);
    assert_eq!(batch[0]["name"], "other");
    assert_eq!(batch[1]["id"], empty["id"]);
    let pending_url = format!("opengit://{}/alice/pending", server.1);
    assert_eq!(g(&["ls-remote", &pending_url]), g(&["ls-remote", &url]));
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

#[tokio::test]
async fn project_first_column_and_mr() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    let board = "alice/dev";
    let project = og.run(&["project", "create", "dev"]);
    let column = og.run(&["project", "column", "create", board, "Review"]);
    assert!(column["id"].as_i64().unwrap() > 3);
    let col = column["id"].to_string();
    assert_eq!(og.run(&["project", "list"])[0], project);
    assert_eq!(og.run(&["project", "view", board]), project);
    assert_eq!(
        og.run(&["project", "column", "list", board])
            .as_array()
            .unwrap()
            .len(),
        4
    );
    og.run(&[
        "project",
        "column",
        "edit",
        board,
        &col,
        "--name",
        "待评审",
        "--position",
        "0",
    ]);
    og.run(&["project", "edit", board, "--description", "新版本"]);
    og.run(&["repo", "create", "demo", "--add-readme"]);
    let base = og.run(&["branch", "create", "feature"]);
    fs::write(root.join("change"), "example").unwrap();
    og.run(&[
        "commit",
        "create",
        "-b",
        "feature",
        "--expected",
        base["oid"].as_str().unwrap(),
        "-m",
        "feature",
        "--put",
        "file=change",
    ]);
    og.run(&["mr", "create", "--head", "feature", "-t", "合并变更"]);
    let iteration = og.run(&[
        "project",
        "iteration",
        "create",
        board,
        "Sprint",
        "--start",
        "100",
        "--end",
        "200",
    ]);
    let sprint = iteration["id"].to_string();
    let edit = [
        "project",
        "iteration",
        "edit",
        board,
        &sprint,
        "--version",
        "1",
        "--end",
        "300",
    ];
    assert_eq!(og.run(&edit)["version"], 2);
    og.reject(&edit);
    assert_eq!(
        og.run(&["project", "iteration", "list", board])[0]["end"],
        300
    );
    let add = [
        "project",
        "item",
        "add",
        board,
        "alice/demo",
        "1",
        "--column",
        &col,
        "--iteration",
        &sprint,
    ];
    let card = og.run(&add);
    assert_eq!(card["item"]["kind"], "mr");
    assert_eq!(card["iteration"], iteration["id"]);
    og.reject(&add);
    let id = card["id"].to_string();
    let delete_iteration = ["project", "iteration", "delete", board, &sprint, "--yes"];
    og.reject(&delete_iteration);
    og.reject(&["project", "column", "delete", board, &col, "--yes"]);
    og.run(&[
        "project", "item", "edit", board, &id, "--column", "3", "--note", "通过",
    ]);
    assert_eq!(
        og.run(&["project", "item", "list", board, "--column", "3"])[0]["note"],
        "通过"
    );
    og.run(&["project", "column", "delete", board, &col, "--yes"]);
    let unassigned = ["project", "item", "list", board, "--iteration", "0"];
    assert_eq!(og.run(&unassigned), serde_json::json!([]));
    assert_eq!(
        og.run(&["project", "item", "list", board, "--iteration", &sprint])[0]["id"],
        card["id"]
    );
    og.run(&["project", "item", "edit", board, &id, "--iteration", "0"]);
    assert_eq!(og.run(&unassigned)[0]["iteration"], 0);
    og.run(&delete_iteration);
    assert_eq!(
        og.run(&["project", "iteration", "list", board]),
        serde_json::json!([])
    );
    og.run(&["project", "close", board]);
    assert_eq!(og.run(&["project", "list", "--closed"])[0]["closed"], true);
    og.reject(&["project", "item", "delete", board, &id, "--yes"]);
    og.run(&["project", "reopen", board]);
    og.run(&["project", "item", "delete", board, &id, "--yes"]);
    og.reject(&["project", "delete", board]);
    og.run(&["project", "delete", board, "--yes"]);
    og.reject(&["project", "view", board]);
    assert_eq!(og.run(&["mr", "view", "1"])["title"], "合并变更");
}

#[tokio::test]
async fn saved_search_round_trip() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let og = Og {
        dir: root,
        host: &server.1,
        token: &token,
    };
    let repo = og.run(&["repo", "create", "demo"]);
    let initial = call!(
        client,
        &token,
        commit_file,
        FileChange {
            repo: "alice/demo".into(),
            branch: "main".into(),
            path: "src/search.rs".into(),
            message: "search fixture".into(),
            content: "检索第一行\n检索第二行\n".as_bytes().to_vec(),
            ..Default::default()
        }
    );
    let first = og.run(&["search", "run", "检索", "--repos", "alice/demo", "-L", "1"]);
    assert_eq!(first["hits"][0]["line"], 1);
    assert_eq!(first["truncated"], true);
    assert_eq!(first["incomplete"], false);
    assert_eq!(first["next"], 1);
    let (rows, warning) = og.output(&["search", "run", "检索", "-L", "1"], true);
    assert!(rows.contains("检索第一行") && !rows.contains("检索第二行"));
    assert!(warning.contains("--after 1"));
    let save = [
        "search",
        "save",
        "code",
        "检索",
        "--repos",
        "alice/demo",
        "--revision",
        "main",
        "--path",
        "src",
    ];
    let saved = og.run(&save);
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["search"]["repos"][0], repo["id"]);
    assert_eq!(saved["search"]["revision"], "main");
    assert_eq!(saved["search"]["path"], "src");
    og.reject(&save);
    assert_eq!(og.run(&["search", "view", "code"]), saved);
    let (definition, _) = og.output(&["search", "view", "code"], true);
    assert!(definition.contains("code v1") && definition.contains("检索"));
    let rerun = og.run(&["search", "rerun", "code", "-L", "1"]);
    assert_eq!(rerun["hits"], first["hits"]);
    assert_eq!(rerun["truncated"], first["truncated"]);
    assert_eq!(rerun["incomplete"], first["incomplete"]);
    assert_eq!(rerun["next"], first["next"]);
    assert_ne!(rerun["next_cursor"], first["next_cursor"]);
    let second = og.run(&[
        "search",
        "rerun",
        "code",
        "--after",
        &first["next"].to_string(),
    ]);
    assert_eq!(second["hits"][0]["line"], 2);
    assert_eq!(second["truncated"], false);
    let another = og.run(&["search", "save", "docs", "OpenGit"]);
    assert_eq!(
        og.run(&["search", "list", "-L", "1"]),
        serde_json::json!([saved])
    );
    assert_eq!(
        og.run(&["search", "list", "--after", "code"]),
        serde_json::json!([another])
    );
    let edit = ["search", "save", "code", "第二行", "--version", "1"];
    let updated = og.run(&edit);
    assert_eq!(updated["version"], 2);
    og.reject(&edit);
    assert_eq!(og.run(&["search", "view", "code"]), updated);
    let result = og.run(&["search", "rerun", "code"]);
    assert_eq!(result["hits"], second["hits"]);
    og.reject(&["search", "delete", "code"]);
    og.run(&["search", "delete", "code", "--yes"]);
    og.reject(&["search", "view", "code"]);
    og.reject(&["search", "rerun", "code"]);
    call!(
        client,
        &token,
        commit_file,
        FileChange {
            repo: "alice/demo".into(),
            branch: "main".into(),
            path: "large.txt".into(),
            message: "large file".into(),
            content: vec![b'a'; 2 * 1024 * 1024 + 1],
            expected: initial.oid,
            ..Default::default()
        }
    );
    let partial = og.run(&["search", "rerun", "docs"]);
    assert_eq!(partial["incomplete"], true);
    assert_eq!(partial["truncated"], false);
    let (_, warning) = og.output(&["search", "rerun", "docs"], true);
    assert!(warning.contains("不完整") && !warning.contains("--after"));
}
