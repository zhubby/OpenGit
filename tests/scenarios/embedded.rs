// [INPUT]: 真实 Git 客户端、临时裸仓库和无 Git 的服务进程
// [OUTPUT]: 文件模式、保护分支、浅历史、隔离包、代码查询、归档和 GC 的互通验证
// [POS]: 通过用户接口写入，用独立 Git 客户端核对对象
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::native::native_git;
use super::*;
use std::io::Read;

#[tokio::test]
async fn file_edits_preserve_modes_and_reject_before_writing() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("data");
    let (server, mut client) = start(&data).await;
    let token = activate(&mut client).await;
    let repo = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "files".into(),
            ..Default::default()
        }
    );
    let dir = data.join("repos").join(&repo.id);
    let run = |args: &[&str]| git(root, &server.1, &token, args, true);
    run(&["init", "-b", "main"]);
    fs::write(root.join("build"), "v1").unwrap();
    run(&["add", "--chmod=+x", "build"]);
    std::os::unix::fs::symlink("build", root.join("link")).unwrap();
    run(&["add", "link"]);
    run(&["commit", "-m", "initial"]);
    run(&[
        "push",
        &format!("opengit://{}/alice/files", server.1),
        "main",
    ]);
    let bare = |args: &[&str]| git(&dir, "", "", args, true);
    for (path, mode) in [("build", "100755"), ("link", "120000")] {
        let change = FileChange {
            repo: repo.id.clone(),
            branch: "main".into(),
            path: path.into(),
            content: b"v2".to_vec(),
            message: "edit".into(),
            expected: bare(&["rev-parse", "HEAD"]),
            ..Default::default()
        };
        call!(client, &token, commit_file, change);
        assert!(bare(&["ls-tree", "HEAD", path]).starts_with(mode));
    }
    call!(
        client,
        &token,
        set_rules,
        Rules {
            repo: repo.id.clone(),
            require_mr: true,
            ..Default::default()
        }
    );
    let before = bare(&["count-objects", "-v"]);
    let change = FileChange {
        repo: repo.id,
        branch: "main".into(),
        path: "new".into(),
        content: b"rejected".to_vec(),
        message: "direct edit".into(),
        expected: bare(&["rev-parse", "HEAD"]),
        ..Default::default()
    };
    assert_eq!(
        client
            .commit_file(req(&token, change))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(bare(&["count-objects", "-v"]), before);
}

fn offline(root: &Path, action: &str, success: bool) {
    let result = Command::new(SERVER)
        .env("OPENGIT_DATA", root)
        .env("PATH", "")
        .arg(action)
        .output()
        .unwrap();
    assert_eq!(
        result.status.success(),
        success,
        "{action} {}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[tokio::test]
async fn embedded_lifecycle() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("data");
    let (server, mut c, addrs) = launch(&data, true).await;
    let a = activate(&mut c).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let dir = data.join("repos").join(&r.id);
    let url = format!("opengit://{}/alice/demo", server.1);
    let g = |args: &[&str]| git(root, &server.1, &a, args, true);
    g(&["init", "-b", "main", "src"]);
    let src = root.join("src");
    let run = |args: &[&str]| git(&src, &server.1, &a, args, true);
    run(&["remote", "add", "origin", &url]);
    fs::create_dir(src.join("docs")).unwrap();
    let mut body = (0..5000).map(|n| format!("line {n}\n")).collect::<String>();
    fs::write(src.join("docs/SECURITY.md"), &body).unwrap();
    run(&["add", "."]);
    run(&["commit", "-m", "initial"]);
    let lock = dir.join("refs/heads/main.lock");
    fs::write(&lock, b"occupied").unwrap();
    git(&src, &server.1, &a, &["push", "origin", "main"], false);
    assert!(!data.join("pending").join(&r.id).exists());
    assert!(!dir.join("refs/heads/main").exists());
    fs::remove_file(lock).unwrap();
    run(&["push", "origin", "main"]);
    let base = run(&["rev-parse", "HEAD"]);
    g(&["clone", &url, "reader"]);
    body.push_str("报告问题\n");
    fs::write(src.join("docs/SECURITY.md"), &body).unwrap();
    run(&["commit", "-am", "new line"]);
    run(&["tag", "-a", "v1", "-m", "version"]);
    run(&[
        "push",
        "--atomic",
        "-o",
        "ci=fast",
        "origin",
        "main",
        "--tags",
        "HEAD:refs/heads/topic",
    ]);
    let partial = [
        "clone",
        "--filter=blob:none",
        "--no-checkout",
        &url,
        "partial",
    ];
    g(&partial);
    assert!(
        g(&[
            "-C",
            "partial",
            "rev-list",
            "--objects",
            "--missing=print",
            "HEAD"
        ])
        .lines()
        .any(|l| l.starts_with('?'))
    );
    g(&["-C", "partial", "checkout", "main"]);
    assert_eq!(
        fs::read_to_string(root.join("partial/docs/SECURITY.md")).unwrap(),
        body
    );
    run(&["notes", "add", "-m", "note"]);
    run(&["push", "origin", "refs/notes/commits"]);
    g(&[
        "-C",
        "reader",
        "fetch",
        "origin",
        "refs/notes/commits:refs/notes/commits",
    ]);

    let tip = run(&["rev-parse", "HEAD"]);
    g(&["-C", "reader", "fetch"]);
    assert_eq!(g(&["-C", "reader", "rev-parse", "v1^{}"]), tip);
    assert_eq!(g(&["-C", "reader", "rev-parse", "origin/main"]), tip);
    assert_eq!(g(&["-C", "reader", "notes", "show", "origin/main"]), "note");
    run(&["push", "--force", "origin", "HEAD~1:refs/heads/topic"]);
    git(
        &src,
        &server.1,
        &a,
        &["push", "--force", "origin", "HEAD~1:refs/heads/main"],
        false,
    );
    assert!(run(&["ls-remote", "origin", "main"]).starts_with(&tip));
    run(&["push", "origin", "--delete", "topic", "v1"]);
    assert!(run(&["ls-remote", "origin", "topic", "v1"]).is_empty());
    g(&["clone", "--depth=1", &url, "short"]);
    assert_eq!(g(&["-C", "short", "rev-list", "--count", "HEAD"]), "1");
    g(&["-C", "short", "fetch", "--unshallow"]);
    assert_eq!(g(&["-C", "short", "rev-list", "--count", "HEAD"]), "2");
    let http = format!("http://{}/alice/demo.git", addrs[0]);
    native_git(root, &a, &["clone", "--depth=1", &http, "http"], true);
    assert_eq!(g(&["-C", "http", "rev-list", "--count", "HEAD"]), "1");
    native_git(root, &a, &["-C", "http", "fetch", "--unshallow"], true);
    assert_eq!(g(&["-C", "http", "rev-list", "--count", "HEAD"]), "2");

    let query = CodeQuery {
        repo: r.id.clone(),
        base,
        query: "报告".into(),
        ..Default::default()
    };
    for (action, path, expected) in [
        ("tree", "docs", "SECURITY.md"),
        ("refs", "", "refs/heads/main"),
        ("file", "docs/SECURITY.md", "报告问题"),
        ("security", "", "报告问题"),
        ("log", "docs/SECURITY.md", "new line"),
        ("diff", "docs", "+报告问题"),
        ("search", "", "docs/SECURITY.md:5001:报告问题"),
        ("blame", "docs/SECURITY.md", "author Test"),
    ] {
        let result = call!(
            c,
            &a,
            read_code,
            CodeQuery {
                action: action.into(),
                path: path.into(),
                ..query.clone()
            }
        );
        assert!(
            String::from_utf8_lossy(&result.data).contains(expected),
            "{action}"
        );
    }
    let mut raw = c
        .read_raw(req(
            &a,
            RawFileQuery {
                repo: r.id.clone(),
                path: "docs/SECURITY.md".into(),
                ..Default::default()
            },
        ))
        .await
        .unwrap()
        .into_inner();
    let meta = raw.message().await.unwrap().unwrap().meta.unwrap();
    assert_eq!(meta.repo, r.id);
    assert_eq!(meta.path, "docs/SECURITY.md");
    assert_eq!(meta.size, body.len() as i64);
    let mut raw_body = Vec::new();
    while let Some(part) = raw.message().await.unwrap() {
        raw_body.extend(part.data);
    }
    assert_eq!(raw_body, body.as_bytes());

    let mut archive = call!(c, &a, archive, query.clone());
    let mut bytes = Vec::new();
    while let Some(part) = archive.message().await.unwrap() {
        bytes.extend(part.data);
    }
    let mut tar = tar::Archive::new(bytes.as_slice());
    let mut file = tar
        .entries()
        .unwrap()
        .map(Result::unwrap)
        .find(|e| e.path().unwrap() == Path::new("docs/SECURITY.md"))
        .unwrap();
    let mut read = String::new();
    file.read_to_string(&mut read).unwrap();
    assert_eq!(read, body);
    let mut zip = call!(
        c,
        &a,
        archive,
        CodeQuery {
            format: "zip".into(),
            ..query
        }
    );
    let mut zip_bytes = Vec::new();
    while let Some(part) = zip.message().await.unwrap() {
        zip_bytes.extend(part.data);
    }
    assert!(zip_bytes.starts_with(b"PK\x03\x04"));
    assert!(
        zip_bytes
            .windows(b"docs/SECURITY.md".len())
            .any(|v| v == b"docs/SECURITY.md")
    );
    drop(server);
    let staging = dir.join("opengit-incoming-AbCdEf123456");
    fs::create_dir(&staging).unwrap();
    for action in ["verify", "gc", "gc", "verify"] {
        offline(&data, action, true);
    }
    assert!(!staging.exists());
    git(&dir, "", "", &["fsck", "--full", "--strict"], true);
    let (server, _) = start(&data).await;
    git(
        root,
        &server.1,
        &a,
        &[
            "clone",
            &format!("opengit://{}/alice/demo", server.1),
            "copy",
        ],
        true,
    );
    assert_eq!(
        fs::read_to_string(root.join("copy/docs/SECURITY.md")).unwrap(),
        body
    );
    drop(server);
    let pack = fs::read_dir(dir.join("objects/pack"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|p| p.extension().unwrap() == "pack")
        .unwrap();
    for path in [pack.with_extension("idx"), pack] {
        let original = fs::read(&path).unwrap();
        let mut corrupt = original.clone();
        *corrupt.last_mut().unwrap() ^= 1;
        fs::remove_file(&path).unwrap();
        fs::write(&path, corrupt).unwrap();
        offline(&data, "verify", false);
        fs::write(&path, original).unwrap();
    }
}
