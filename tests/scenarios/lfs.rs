// [INPUT]: 独立回环实例、临时用户及真实 Git LFS 客户端
// [OUTPUT]: 大文件推拉、越权拒绝、摘要校验、整库与单仓恢复回归
// [POS]: 复用协议测试进程，与受限导入共享 HTTP 测试工具，不读取用户配置或凭据
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::{Read, Write};

pub(super) fn exchange(
    endpoint: &str,
    auth: &str,
    method: &str,
    path: &str,
    data: &[u8],
) -> (u16, Vec<u8>) {
    let mut conn = std::net::TcpStream::connect(endpoint).unwrap();
    conn.set_read_timeout(Some(std::time::Duration::from_secs(10)))
        .unwrap();
    write!(conn,"{method} /alice/demo.git/info/lfs/{path} HTTP/1.1\r\nHost: {endpoint}\r\nAuthorization: {auth}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",data.len()).unwrap();
    conn.write_all(data).unwrap();
    let mut reply = Vec::new();
    conn.read_to_end(&mut reply).unwrap();
    let code = std::str::from_utf8(&reply[9..12]).unwrap().parse().unwrap();
    let body = reply.windows(4).position(|v| v == b"\r\n\r\n").unwrap() + 4;
    (code, reply.split_off(body))
}

pub(super) fn basic(login: &str, token: &str) -> String {
    format!("Basic {}", STANDARD.encode(format!("{login}:{token}")))
}

pub(super) fn request(
    endpoint: &str,
    user: &str,
    token: &str,
    method: &str,
    path: &str,
    data: &[u8],
) -> u16 {
    exchange(endpoint, &basic(user, token), method, path, data).0
}

#[tokio::test]
async fn lfs_integrity_and_grants() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c, urls) = launch(tmp.path(), true).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let oid = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let path = format!("objects/{oid}");
    let req = |login, token, verb, data: &[u8]| request(&urls[0], login, token, verb, &path, data);
    assert_eq!(req("alice", &a, "PUT", b"xyz"), 422);
    assert_eq!(req("alice", &a, "GET", b""), 404);
    assert_eq!(req("alice", &a, "PUT", b"abc"), 200);
    assert_eq!(req("alice", &a, "PUT", b"abc"), 200);
    let r = call!(
        c,
        &a,
        update_repository,
        RepoPatch {
            repo: r.id.clone(),
            version: r.version,
            public: Some(true),
            ..Default::default()
        }
    );
    assert_eq!(exchange(&urls[0], "", "GET", &path, b"").0, 200);
    let r = call!(
        c,
        &a,
        update_repository,
        RepoPatch {
            repo: r.id.clone(),
            version: r.version,
            public: Some(false),
            ..Default::default()
        }
    );
    assert_eq!(exchange(&urls[0], "", "GET", &path, b"").0, 401);
    assert_eq!(req("bob", &b, "GET", b""), 404);
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: r.id.clone(),
            login: "bob".into(),
            role: 1,
            ..Default::default()
        }
    );
    assert_eq!(req("bob", &b, "GET", b""), 200);
    assert_eq!(req("bob", &b, "PUT", b"abc"), 403);
    assert_eq!(req("alice", &b, "GET", b""), 401);
    let token = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: r.id.clone(),
            role: 1,
            ..Default::default()
        }
    );
    let pending = "a".repeat(64);
    let batch = serde_json::json!({
        "operation":"download",
        "objects":[
            {"oid":oid,"size":3},
            {"oid":pending,"size":3},
            {"oid":oid,"size":4},
            {"oid":"\0","size":1},
        ]
    })
    .to_string();
    let (code, body) = exchange(
        &urls[0],
        &basic("alice", &token.token),
        "POST",
        "objects/batch",
        batch.as_bytes(),
    );
    assert_eq!(code, 200);
    assert!(!String::from_utf8_lossy(&body).contains(&token.token));
    let answer: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let objects = &answer["objects"];
    assert_eq!(objects[1]["error"]["code"], 404);
    assert_eq!(objects[2]["error"]["code"], 422);
    assert_eq!(objects[3]["error"]["code"], 422);
    let download = &objects[0]["actions"]["download"];
    let ticket = download["header"]["Authorization"].as_str().unwrap();
    assert_eq!(
        exchange(&urls[0], ticket, "GET", &path, b""),
        (200, b"abc".to_vec())
    );
    assert_eq!(exchange(&urls[0], ticket, "PUT", &path, b"abc").0, 401);
    assert_eq!(
        exchange(&urls[0], ticket, "GET", &format!("objects/{pending}"), b"").0,
        401
    );
    call!(c, &a, revoke_token, Key { id: token.id });
    assert_eq!(exchange(&urls[0], ticket, "GET", &path, b"").0, 401);
    call!(
        c,
        &a,
        update_repository,
        RepoPatch {
            repo: r.id.clone(),
            version: r.version,
            quota: Some(1),
            ..Default::default()
        }
    );
    let missing = format!("objects/{}", "a".repeat(64));
    assert_eq!(request(&urls[0], "alice", &a, "PUT", &missing, b"xyz"), 413);
    // LFS requests identify objects by oid rather than a repository path. Any
    // active path policy therefore blocks both directions instead of allowing
    // an object-id lookup to bypass the policy.
    call!(
        c,
        &a,
        set_path_rule,
        PathRule {
            repo: r.id.clone(),
            pattern: "private/**".into(),
            subject: "*".into(),
            action: "read".into(),
            effect: "deny".into(),
            ..Default::default()
        }
    );
    assert_eq!(req("alice", &a, "GET", b""), 403);
    call!(
        c,
        &a,
        set_path_rule,
        PathRule {
            repo: r.id.clone(),
            pattern: "private/**".into(),
            subject: "*".into(),
            action: "write".into(),
            effect: "deny".into(),
            ..Default::default()
        }
    );
    assert_eq!(req("alice", &a, "PUT", b"abc"), 403);
}

#[tokio::test]
async fn real_lfs_roundtrip_and_restore() {
    if !Command::new("git-lfs")
        .arg("version")
        .output()
        .is_ok_and(|o| o.status.success())
    {
        eprintln!("git-lfs unavailable");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("data");
    let (server, mut c, urls) = launch(&data, true).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let run = |dir: &Path, token: &str, args: &[&str]| {
        let out = Command::new("git")
            .current_dir(dir)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("HOME", root)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("NO_PROXY", "127.0.0.1")
            .env("LFS_TEST_TOKEN", token)
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "credential.helper")
            .env(
                "GIT_CONFIG_VALUE_0",
                r#"!f() { echo username=alice; echo "password=$LFS_TEST_TOKEN"; }; f"#,
            )
            .args([
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@invalid.local",
                "-c",
                "lfs.transfer.maxretries=1",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?} {}",
            String::from_utf8_lossy(&out.stderr).replace(token, "<redacted>")
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    };
    let src = root.join("src");
    run(root, &a, &["init", "-b", "main", "src"]);
    let url = format!("http://{}/alice/demo.git", urls[0]);
    run(&src, &a, &["remote", "add", "origin", &url]);
    run(&src, &a, &["lfs", "install", "--local"]);
    run(&src, &a, &["lfs", "track", "*.bin"]);
    let payload = vec![31_u8; 2 * 1024 * 1024 + 67];
    fs::write(src.join("file.bin"), &payload).unwrap();
    run(&src, &a, &["add", "."]);
    run(&src, &a, &["commit", "-m", "file"]);
    let pointer = run(&src, &a, &["show", "HEAD:file.bin"]);
    let oid = pointer
        .lines()
        .find_map(|s| s.strip_prefix("oid sha256:"))
        .unwrap();
    run(&src, &a, &["push", "-u", "origin", "main"]);
    let file = data
        .join("repos")
        .join(&repo.id)
        .join("lfs/objects")
        .join(&oid[..2])
        .join(oid);
    assert_eq!(fs::read(&file).unwrap(), payload);
    let unused = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert_eq!(
        request(
            &urls[0],
            "alice",
            &a,
            "PUT",
            &format!("objects/{unused}"),
            b"abc"
        ),
        200
    );
    let fork = call!(
        c,
        &a,
        fork_repository,
        ForkSpec {
            repo: repo.id,
            name: "derived".into(),
            ..Default::default()
        }
    );
    let files = data.join("repos").join(fork.id).join("lfs/objects");
    assert_eq!(fs::read(files.join(&oid[..2]).join(oid)).unwrap(), payload);
    assert!(!files.join(&unused[..2]).join(unused).exists());
    let orphan = file.with_file_name(format!("{}{}", &oid[..2], "0".repeat(62)));
    fs::write(&orphan, b"incomplete transaction").unwrap();
    drop(server);
    let backup = root.join("backup");
    let dest = root.join("restore");
    let offline = |action: &str, path: &Path| {
        let mut cmd = Command::new(SERVER);
        if path == dest {
            restored_database(&mut cmd);
        }
        cmd.env("OPENGIT_DATA", path)
            .env("OPENGIT_RECOVERY_TOKEN", SECRET)
            .arg(action)
            .arg(&backup)
            .output()
            .unwrap()
    };
    for (action, target) in [("gc", &data), ("backup", &data), ("restore", &dest)] {
        let out = offline(action, target);
        assert!(
            out.status.success(),
            "{action} {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    assert!(!orphan.exists());
    let mut corrupt = payload.clone();
    corrupt[0] = 0;
    fs::write(&file, corrupt).unwrap();
    assert!(!offline("verify", &data).status.success());
    let (_server, _c, urls) = launch(&dest, true).await;
    let url = format!("http://{}/alice/demo.git", urls[0]);
    run(root, SECRET, &["clone", &url, "dst"]);
    let dst = root.join("dst");
    run(&dst, SECRET, &["lfs", "install", "--local"]);
    run(&dst, SECRET, &["lfs", "pull"]);
    assert_eq!(fs::read(dst.join("file.bin")).unwrap(), payload);
}

#[tokio::test]
async fn lfs_web_download_rpc_resolves_pointer_and_enforces_path_rules() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (_server, mut c, urls) = launch(&root, true).await;
    let alice = activate(&mut c).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let oid = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert_eq!(
        request(
            &urls[0],
            "alice",
            &alice,
            "PUT",
            &format!("objects/{oid}"),
            b"abc"
        ),
        200
    );
    let pointer = format!("version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize 3\n");
    let commit = call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.id.clone(),
            branch: "main".into(),
            path: "assets/file.bin".into(),
            content: pointer.as_bytes().to_vec(),
            message: "add lfs pointer".into(),
            ..Default::default()
        }
    );
    let mut stream = c
        .download_lfs(req(
            &alice,
            LfsFileQuery {
                repo: repo.id.clone(),
                revision: commit.oid.clone(),
                path: "assets/file.bin".into(),
            },
        ))
        .await
        .unwrap()
        .into_inner();
    let mut body = Vec::new();
    while let Some(chunk) = stream.message().await.unwrap() {
        body.extend_from_slice(&chunk.data);
    }
    assert_eq!(body, b"abc");

    call!(
        c,
        &alice,
        set_path_rule,
        PathRule {
            repo: repo.id.clone(),
            pattern: "assets/**".into(),
            subject: "*".into(),
            action: "read".into(),
            effect: "deny".into(),
            ..Default::default()
        }
    );
    let denied = c
        .download_lfs(req(
            &alice,
            LfsFileQuery {
                repo: repo.id.clone(),
                revision: commit.oid,
                path: "assets/file.bin".into(),
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(denied.code(), tonic::Code::PermissionDenied);
}

#[tokio::test]
async fn lfs_web_download_rpc_rejects_non_pointer_and_mismatched_pointer() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (_server, mut c, urls) = launch(&root, true).await;
    let alice = activate(&mut c).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let plain = call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.id.clone(),
            branch: "main".into(),
            path: "plain.txt".into(),
            content: b"plain".to_vec(),
            message: "plain".into(),
            ..Default::default()
        }
    );
    let error = c
        .download_lfs(req(
            &alice,
            LfsFileQuery {
                repo: repo.id.clone(),
                revision: plain.oid.clone(),
                path: "plain.txt".into(),
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(error.code(), tonic::Code::InvalidArgument);

    let oid = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert_eq!(
        request(
            &urls[0],
            "alice",
            &alice,
            "PUT",
            &format!("objects/{oid}"),
            b"abc"
        ),
        200
    );
    let pointer = format!("version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize 4\n");
    let mismatch = call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.id.clone(),
            branch: "main".into(),
            path: "bad.bin".into(),
            content: pointer.as_bytes().to_vec(),
            message: "bad pointer".into(),
            expected: plain.oid,
            ..Default::default()
        }
    );
    let error = c
        .download_lfs(req(
            &alice,
            LfsFileQuery {
                repo: repo.id,
                revision: mismatch.oid,
                path: "bad.bin".into(),
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(error.code(), tonic::Code::FailedPrecondition);
}
