// [INPUT]: 真实 og、Git、适配器和回环服务
// [OUTPUT]: 可复用的隔离 og 进程调用、账号邮箱设置与提交作者匹配、登录隔离、子进程数据库与登录密钥隔离、仓库定位、协作与发布回归
// [POS]: 使用私有临时配置目录，不接触用户登录和远端
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;
use std::{io::Write, os::unix::fs::PermissionsExt};

const OG: &str = env!("CARGO_BIN_EXE_og");

fn process(root: &Path, exe: &str) -> Command {
    let mut cmd = Command::new(exe);
    for (key, _) in env::vars_os() {
        if key.to_string_lossy().starts_with("OPENGIT_") {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(root)
        .env("OPENGIT_CONFIG_DIR", root.join("config"))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env(
            "PATH",
            format!(
                "{}:{}",
                Path::new(HELPER).parent().unwrap().display(),
                env::var("PATH").unwrap()
            ),
        );
    cmd
}

pub(super) fn call_og(root: &Path, args: &[&str], input: &str, ok: bool) -> Value {
    let mut child = process(root, OG)
        .arg("--json")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    if !input.is_empty() {
        for bytes in [&output.stdout, &output.stderr] {
            assert!(!String::from_utf8_lossy(bytes).contains(input));
        }
    }
    assert_eq!(
        output.status.success(),
        ok,
        "{args:?} {}",
        String::from_utf8_lossy(&output.stderr)
    );
    if ok {
        serde_json::from_slice(&output.stdout).unwrap()
    } else {
        assert!(output.stdout.is_empty());
        Value::Null
    }
}

#[tokio::test]
async fn cli_workflow() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, _) = start(&root.join("data")).await;
    let run = |args: &[&str]| call_og(root, args, "", true);
    let login = call_og(
        root,
        &[
            "auth",
            "activate",
            "alice",
            "--email",
            "Alice@Example.com",
            "--host",
            &server.1,
            "--plaintext",
        ],
        SECRET,
        true,
    );
    assert_eq!(login["login"], "alice");
    assert!(login.get("email").is_none());
    let email = run(&["auth", "email"]);
    assert_eq!(email["email"], "alice@example.com");
    assert_eq!(email["placeholder"], false);
    let changed = run(&["auth", "email", "--set", "Alice+git@example.com"]);
    assert_eq!(changed["email"], "alice+git@example.com");
    assert_eq!(run(&["auth", "email"]), changed);
    assert_eq!(
        fs::metadata(root.join("config/session.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(run(&["auth", "status"])["host"], server.1);
    assert_eq!(run(&["org", "create", "team"])["name"], "team");
    assert_eq!(run(&["org", "members", "team"])[0]["login"], "alice");
    run(&["repo", "create", "team/project", "--add-readme", "--clone"]);
    assert_eq!(run(&["repo", "list"])[0]["name"], "project");
    let dir = root.join("project");
    assert!(dir.join("README.md").exists());
    let project = |args: &[&str]| {
        let out = process(root, OG)
            .current_dir(&dir)
            .arg("--json")
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?} {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    assert_eq!(project(&["repo", "view"])["owner"], "team");
    let issue = project(&["issue", "create", "-t", "修订文档", "-b", "变更说明"]);
    assert_eq!(issue["number"], 1);
    project(&["issue", "comment", "1", "-b", "处理中"]);
    assert_eq!(
        project(&["issue", "view", "1", "--comments"])["comments"][0]["body"],
        "处理中"
    );
    project(&["issue", "close", "1"]);
    assert_eq!(project(&["issue", "list"]), serde_json::json!([]));
    project(&["issue", "reopen", "1"]);
    call_og(root, &["mr", "close", "1", "-R", "team/project"], "", false);
    let git = |args: &[&str]| {
        let out = process(root, "git")
            .current_dir(&dir)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=alice+git@example.com",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["checkout", "-b", "doc"]);
    fs::write(dir.join("README.md"), "revision\n").unwrap();
    git(&["commit", "-am", "change"]);
    git(&["push", "origin", "doc"]);
    for args in [
        &["commit", "view", "doc"][..],
        &["commit", "list", "--revision", "doc"],
    ] {
        let history = project(args);
        let oid = history["oid"].as_str().unwrap();
        assert_eq!(history["author_logins"][oid], "alice");
        assert!(!history.to_string().contains("alice+git@example.com"));
    }
    let mr = project(&["pr", "create", "-t", "update", "--closes", "1", "--draft"]);
    assert_eq!(mr["number"], 2);
    assert_eq!(mr["head"], "doc");
    call_og(root, &["mr", "merge", "2", "-R", "team/project"], "", false);
    project(&["mr", "ready", "2"]);
    run(&["auth", "invite", "bob", "--output", "invitation"]);
    let invite = fs::read_to_string(root.join("invitation")).unwrap();
    let bob = root.join("bob");
    fs::create_dir(&bob).unwrap();
    call_og(
        &bob,
        &[
            "auth",
            "accept-invite",
            "bob",
            "--email",
            "bob@example.com",
            "--host",
            &server.1,
            "--plaintext",
        ],
        invite.trim(),
        true,
    );
    call_og(
        &bob,
        &["auth", "email", "--set", "ALICE+Git@example.com"],
        "",
        false,
    );
    assert_eq!(
        call_og(&bob, &["auth", "email"], "", true)["email"],
        "bob@example.com"
    );
    let approve = ["mr", "review", "2", "-R", "team/project", "--approve"];
    call_og(&bob, &approve, "", false);
    project(&["repo", "grant", "bob", "--role", "write"]);
    call_og(&bob, &approve, "", true);
    assert_eq!(project(&["mr", "status", "2"])["approvals"], 1);
    project(&["repo", "revoke", "bob", "--yes"]);
    assert_eq!(project(&["mr", "status", "2"])["approvals"], 0);
    project(&["mr", "review", "2", "--comment", "-b", "ok"]);
    assert!(
        project(&["mr", "diff", "2"])["diff"]
            .as_str()
            .unwrap()
            .contains("+revision")
    );
    assert_eq!(
        project(&["mr", "status", "2"])["reasons"],
        serde_json::json!([])
    );
    assert_eq!(
        project(&["mr", "merge", "2", "--squash"])["state"],
        "merged"
    );
    assert_eq!(project(&["issue", "view", "1"])["state"], "closed");
    project(&["release", "create", "v1", "--draft"]);
    let content = vec![42u8; 512 * 1024 + 17];
    fs::write(dir.join("input.bin"), &content).unwrap();
    let asset = project(&["release", "upload", "v1", "input.bin"]);
    project(&["release", "publish", "v1"]);
    assert_eq!(
        project(&["release", "view"])["assets"][0]["sha256"],
        asset["sha256"]
    );
    project(&["release", "download", "v1", "input.bin", "-o", "copy.bin"]);
    assert_eq!(fs::read(dir.join("copy.bin")).unwrap(), content);
    call_og(
        root,
        &[
            "-R",
            "team/project",
            "release",
            "download",
            "v1",
            "input.bin",
            "-o",
            "project/copy.bin",
        ],
        "",
        false,
    );
    call_og(root, &["repo", "delete", "team/project"], "", false);
    run(&["repo", "delete", "team/project", "--yes"]);
    run(&["repo", "restore", "team/project"]);
    run(&["auth", "logout"]);
    assert!(!root.join("config/session.json").exists());
    call_og(root, &["auth", "status"], "", false);
}

#[tokio::test]
async fn git_subprocess_credentials() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let token = activate(&mut c).await;
    call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    );
    let wrapper = root.join("git");
    fs::write(
        &wrapper,
        r#"#!/bin/sh
set -eu
test -z "${OPENGIT_BOOTSTRAP-}${OPENGIT_RECOVERY_TOKEN-}"
test -z "${OPENGIT_DATABASE_URL-}${OPENGIT_DATABASE_URL_FILE-}${OPENGIT_DATABASE_CA-}"
test -z "${OPENGIT_TOKEN-}"
printf 'opengit://%s/alice/demo\n' "$OPENGIT_HOST"
"#,
    )
    .unwrap();
    fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700)).unwrap();
    let mut og = process(root, OG);
    og.env("OPENGIT_HOST", &server.1)
        .env("OPENGIT_TOKEN", &token)
        .env("OPENGIT_PLAINTEXT", "1")
        .env("OPENGIT_BOOTSTRAP", SECRET)
        .env("OPENGIT_RECOVERY_TOKEN", SECRET)
        .env("OPENGIT_DATABASE_URL", SECRET)
        .env("OPENGIT_DATABASE_URL_FILE", SECRET)
        .env("OPENGIT_DATABASE_CA", SECRET)
        .env("PATH", root);
    let result = og.args(["repo", "view"]).output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let clone = process(root, OG)
        .env("OPENGIT_HOST", &server.1)
        .env("OPENGIT_TOKEN", &token)
        .args(["repo", "clone", "alice/demo", "--plaintext"])
        .output()
        .unwrap();
    assert!(
        clone.status.success(),
        "{}",
        String::from_utf8_lossy(&clone.stderr)
    );
    assert!(root.join("demo/README.md").is_file());
    assert!(!root.join("config/session.json").exists());
}

#[tokio::test]
async fn bound_credentials() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let token = activate(&mut c).await;
    let (other, _) = start(&root.join("other")).await;
    let login = [
        "auth",
        "login",
        "--host",
        &server.1,
        "--plaintext",
        "--with-token",
    ];
    call_og(root, &login, &token, true);
    call_og(root, &login, "invalid-login-token", false);
    assert_eq!(
        call_og(root, &["auth", "status"], "", true)["login"],
        "alice"
    );
    call_og(root, &["auth", "status", "--host", &other.1], "", false);
    let out = process(root, OG)
        .env("OPENGIT_TOKEN", &token)
        .env("OPENGIT_HOST", &server.1)
        .args(["auth", "status", "--host", &other.1])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("OPENGIT_HOST"));
    call_og(
        root,
        &["health", "--host", "192.0.2.1:50051", "--plaintext"],
        "",
        false,
    );
    let config = root.join("config/session.json");
    fs::set_permissions(&config, fs::Permissions::from_mode(0o644)).unwrap();
    call_og(root, &["auth", "status"], "", false);
}
