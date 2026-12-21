// [INPUT]: 真实 OpenGit 进程、受限导入凭证、临时 Git 仓库与 LFS 对象
// [OUTPUT]: 一次性空仓写入、引用清单与对象限制、过期撤销、任务审计和历史评审分页验证
// [POS]: 复用 journeys 回环与空 PATH 服务，同一用例运行于 SQLite 及 PostgreSQL
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use prost::Message;

const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
fn spec(r: &Repository) -> RepositoryImportRequest {
    RepositoryImportRequest {
        repo: r.id.clone(),
        version: r.version,
        branch: r.branch.clone(),
        task: "test-import".into(),
        refs_digest: "0".repeat(64),
        ..Default::default()
    }
}

#[tokio::test]
async fn atomic_import_and_lfs() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c, urls) = launch(&root.join("data"), true).await;
    let a = activate(&mut c).await;
    assert!(
        c.health(Empty {})
            .await
            .unwrap()
            .into_inner()
            .repository_import
    );
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            branch: "trunk".into(),
            ..Default::default()
        }
    );
    let other = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "other".into(),
            ..Default::default()
        }
    );
    let host = &server.1;
    let url = format!("opengit://{host}/{}", r.id);
    let g = |args: &[&str]| git(root, host, &a, args, true);
    g(&["init", "-b", "trunk", "src"]);
    g(&["-C", "src", "commit", "--allow-empty", "-m", "start"]);
    g(&["-C", "src", "tag", "v1"]);
    let oid = g(&["-C", "src", "rev-parse", "HEAD"]);
    let file = root.join("refs");
    fs::write(
        &file,
        format!("refs/heads/trunk\t{oid}\nrefs/tags/v1\t{oid}\n"),
    )
    .unwrap();
    let sha = Command::new("shasum")
        .args(["-a", "256"])
        .arg(file)
        .output()
        .unwrap();
    assert!(sha.status.success());
    let x = RepositoryImportRequest {
        refs_digest: String::from_utf8(sha.stdout).unwrap()[..64].to_owned(),
        lfs: vec![ImportLfsObject {
            oid: ABC.into(),
            size: 3,
        }],
        ..spec(&r)
    };
    let grant = call!(c, &a, authorize_repository_import, x.clone());
    let token = &grant.token;
    // 管理接口不识别专属传输凭据，同用户其他仓库也不可查。
    assert_eq!(
        c.profile(req(token, User::default()))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    git(
        root,
        host,
        token,
        &["ls-remote", &format!("opengit://{host}/{}", other.id)],
        false,
    );
    let option = format!("opengit.import-empty={}", r.version);
    let push = |args: &[&str], success| {
        let args = [&["-C", "src", "push"][..], args].concat();
        git(root, host, token, &args, success);
    };
    let exact = ["--atomic", "-o", &option, &url, "v1", "trunk"];
    push(&exact, false);
    assert!(g(&["ls-remote", &url]).is_empty());
    let lfs = |method, oid: &str, body: &[u8]| {
        lfs::request(
            &urls[0],
            "alice",
            token,
            method,
            &format!("objects/{oid}"),
            body,
        )
    };
    assert_eq!(lfs("PUT", &"f".repeat(64), b"abc"), 403);
    assert_eq!(lfs("PUT", ABC, b"abcd"), 403);
    let batch = |op: &str, oid: &str| {
        let data = serde_json::json!({"operation":op,"objects":[{"oid":oid,"size":3}]}).to_string();
        lfs::exchange(
            &urls[0],
            &lfs::basic("alice", token),
            "POST",
            "objects/batch",
            data.as_bytes(),
        )
    };
    assert_eq!(batch("download", &"e".repeat(64)).0, 403);
    let ticket = |op: &str| {
        let (status, data) = batch(op, ABC);
        assert_eq!(status, 200);
        let doc: serde_json::Value = serde_json::from_slice(&data).unwrap();
        doc["objects"][0]["actions"][op]["header"]["Authorization"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let path = format!("objects/{ABC}");
    let upload = ticket("upload");
    assert_eq!(
        lfs::exchange(&urls[0], &upload, "PUT", &path, b"abc").0,
        200
    );
    let download = ticket("download");
    assert_eq!(
        lfs::exchange(&urls[0], &download, "GET", &path, b""),
        (200, b"abc".to_vec())
    );
    assert_eq!(lfs("PUT", ABC, b"abc"), 200);
    assert_eq!(lfs("GET", ABC, b""), 200);
    assert_eq!(lfs("GET", &"f".repeat(64), b""), 403);
    push(&["-o", &option, &url, "v1", "trunk"], false);
    push(&["--atomic", &url, "v1", "trunk"], false);
    push(&["--atomic", "-o", &option, &url, "trunk"], false);
    push(
        &["--atomic", "-o", &option, "-o", "more", &url, "v1", "trunk"],
        false,
    );
    assert!(g(&["ls-remote", &url]).is_empty());
    push(&exact, true);
    let refs = git(root, host, token, &["ls-remote", "--symref", &url], true);
    assert!(refs.contains("ref: refs/heads/trunk\tHEAD"));
    assert!(refs.contains(&format!("{oid}\trefs/tags/v1")));
    assert!(refs.contains(&format!("{oid}\trefs/heads/trunk")));
    push(&exact, false);
    assert_eq!(lfs("PUT", ABC, b"abc"), 403);
    assert_eq!(lfs("GET", ABC, b""), 200);
    assert!(
        c.authorize_repository_import(req(&a, x.clone()))
            .await
            .is_err()
    );
    let verify = call!(
        c,
        &a,
        authorize_repository_import,
        RepositoryImportRequest {
            verify_only: true,
            refs_digest: String::new(),
            ..x
        }
    );
    git(root, host, token, &["ls-remote", &url], false);
    assert_eq!(lfs::exchange(&urls[0], &download, "GET", &path, b"").0, 401);
    git(root, host, &verify.token, &["ls-remote", &url], true);
    git(root, host, &verify.token, &["clone", &url, "denied"], false);
    git(
        root,
        host,
        &verify.token,
        &[
            "-C",
            "src",
            "push",
            "--atomic",
            &url,
            "HEAD:refs/heads/other",
        ],
        false,
    );
    g(&["clone", &url, "dst"]);
    g(&["-C", "dst", "fsck", "--full"]);
    assert_eq!(g(&["-C", "dst", "rev-parse", "HEAD"]), oid);
    call!(c, &a, revoke_repository_import, Key { id: verify.id });
    git(root, host, &verify.token, &["ls-remote", &url], false);
    let log = call!(c, &a, list_access_log, Page::default());
    for phase in ["import.authorized", "import.published", "import.revoked"] {
        assert!(log.events.iter().any(|e| {
            e.action == phase && e.actor == "alice" && e.repo == r.id && e.detail == "test-import"
        }));
    }
    assert_eq!(
        log.events
            .iter()
            .filter(|e| e.action == "import.published")
            .count(),
        1
    );
    let encoded = log.encode_to_vec();
    for secret in [token, &verify.token, &a] {
        assert!(
            !encoded
                .windows(secret.len())
                .any(|v| v == secret.as_bytes())
        );
    }
}

#[tokio::test]
async fn import_revocation_and_review_page() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    call!(
        c,
        &a,
        create_organization,
        Org {
            name: "acme".into(),
            ..Default::default()
        }
    );
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            owner: "acme".into(),
            name: "demo".into(),
            ..Default::default()
        }
    );
    let x = spec(&r);
    let restricted = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            role: 5,
            repo: r.id.clone(),
            ..Default::default()
        }
    );
    assert_eq!(
        c.authorize_repository_import(req(&restricted.token, x.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert!(
        c.authorize_repository_import(req(&b, x.clone()))
            .await
            .is_err()
    );
    let parent = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            role: 5,
            ..Default::default()
        }
    );
    let grant = call!(c, &parent.token, authorize_repository_import, x.clone());
    let lookup = |server: &Server, token: &str, ok| {
        let addr = format!("opengit://{}/{}", server.1, r.id);
        git(tmp.path(), &server.1, token, &["ls-remote", &addr], ok)
    };
    lookup(&server, &grant.token, true);
    call!(c, &a, revoke_token, Key { id: parent.id });
    lookup(&server, &grant.token, false);
    let expired = call!(
        c,
        &a,
        authorize_repository_import,
        RepositoryImportRequest {
            ttl: 1,
            ..x.clone()
        }
    );
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    lookup(&server, &expired.token, false);
    let grant = call!(c, &a, authorize_repository_import, x.clone());
    call!(
        c,
        &a,
        set_org_default,
        OrgDefault {
            org: "acme".into(),
            role: 1
        }
    );
    assert_eq!(
        c.authorize_repository_import(req(&a, x.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    let url = format!("opengit://{}/{}", server.1, r.id);
    git(
        tmp.path(),
        &server.1,
        &a,
        &["init", "-b", "main", "src"],
        true,
    );
    git(
        tmp.path(),
        &server.1,
        &a,
        &["-C", "src", "commit", "--allow-empty", "-m", "test"],
        true,
    );
    git(
        tmp.path(),
        &server.1,
        &grant.token,
        &[
            "-C",
            "src",
            "push",
            "--atomic",
            "-o",
            "opengit.import-empty=1",
            &url,
            "main",
        ],
        false,
    );
    let grant = call!(
        c,
        &a,
        authorize_repository_import,
        RepositoryImportRequest { org_role: 1, ..x }
    );
    drop(server);
    let (server, mut c) = start(&root).await;
    lookup(&server, &grant.token, false);
    let mut batch = history::batch(&r.id);
    let mut record = batch.records[3].clone();
    record.body = "x".repeat(65_536);
    for i in 0..65 {
        record.external_id = format!("r{i}");
        let mut single = HistoryBatch {
            repo: r.id.clone(),
            source: batch.source.clone(),
            records: vec![record.clone()],
        };
        if i == 0 {
            batch.records.append(&mut single.records);
            call!(c, &a, import_history, batch.clone());
        } else {
            call!(c, &a, import_history, single);
        }
    }
    let q = ReviewPageQuery {
        repo: r.id.clone(),
        number: 2,
        limit: 200,
        ..Default::default()
    };
    let page = call!(c, &a, list_review_page, q.clone());
    assert!(!page.reviews.is_empty() && page.more && page.next > 0);
    assert!(page.encoded_len() <= 3 * 1024 * 1024);
    assert!(
        page.reviews
            .iter()
            .all(|d| d.reviewer.starts_with("external:"))
    );
    let next = ReviewPageQuery {
        after: page.next,
        ..q
    };
    assert_eq!(
        c.list_review_page(req(&b, next.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let rest = call!(c, &a, list_review_page, next);
    assert!(!rest.more);
    assert_eq!(page.reviews.len() + rest.reviews.len(), 66);
}
