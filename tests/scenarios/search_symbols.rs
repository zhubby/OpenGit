// [INPUT]: 真实 OpenGit 服务、隔离的 og 会话、私有仓库与多语言提交
// [OUTPUT]: 符号查询和重建、增量索引、旧提交及格式升级回退、游标及权限回归
// [POS]: 通过公开 RPC 和 CLI 验证后台索引与 Git 回退的行为一致性
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{og::call_og, *};
use std::time::{Duration, Instant};

async fn create(c: &mut Client, token: &str, name: &str) -> String {
    call!(
        c,
        token,
        create_repository,
        NewRepo {
            name: name.into(),
            ..Default::default()
        }
    )
    .id
}

async fn commit(
    c: &mut Client,
    token: &str,
    repo: &str,
    expected: &str,
    changes: &[(&str, Option<&str>)],
) -> String {
    let files = changes
        .iter()
        .map(|(path, source)| FileChange {
            repo: repo.into(),
            branch: "main".into(),
            expected: expected.into(),
            message: "update declarations".into(),
            path: (*path).into(),
            content: source.unwrap_or_default().as_bytes().to_vec(),
            delete: source.is_none(),
        })
        .collect();
    call!(c, token, commit_files, FileBatch { files }).oid
}

async fn wait_for_index(
    c: &mut Client,
    token: &str,
    repo: &str,
    revision: &str,
) -> SearchIndexStatus {
    let deadline = Instant::now() + Duration::from_secs(20);
    let query = SearchIndexQuery {
        repo: repo.into(),
        ..Default::default()
    };
    loop {
        let result = call!(c, token, get_search_index_status, query.clone());
        let status = result.indexes.into_iter().next().unwrap();
        if status.state == "ready" && status.revision == revision && status.symbols_ready {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "index for {revision}: {status:?}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn rejected(c: &mut Client, token: &str, query: SearchSymbolsRequest, code: Code) {
    let error = c.search_symbols(req(token, query)).await.unwrap_err();
    assert_eq!(error.code(), code, "{error}");
}

#[tokio::test]
async fn index_cli_and_incremental_revision() {
    const RUST: &str = "pub struct Server;\npub fn Serve() {}\npub fn ServeNext() {}\n";
    const SCRIPT: &str = "export function ServeWeb() {}\n";
    const TEXT: &str = "pub fn ServeText() {}\n";

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let alice = activate(&mut c).await;
    let repo = create(&mut c, &alice, "demo").await;
    let base = commit(
        &mut c,
        &alice,
        &repo,
        "",
        &[
            ("src/lib.rs", Some(RUST)),
            ("src/app.ts", Some(SCRIPT)),
            ("src/note.txt", Some(TEXT)),
            ("src1/lib.rs", Some("fn ServeOther() {}")),
        ],
    )
    .await;
    call_og(
        root,
        &[
            "auth",
            "login",
            "--host",
            &server.1,
            "--plaintext",
            "--with-token",
        ],
        &alice,
        true,
    );
    let run = |args: &[&str]| call_og(root, args, "", true);
    let rebuild = run(&[
        "search",
        "index",
        "rebuild",
        "--repo",
        "alice/demo",
        "--wait",
    ]);
    assert_eq!(rebuild["submitted"], 1);
    assert_eq!(rebuild["states"], serde_json::json!(["succeeded"]));
    let status = &run(&["search", "index", "status", "--repo", "alice/demo"])["indexes"][0];
    assert_eq!(status["revision"], base);
    assert_eq!(status["symbols_ready"], true);
    assert_eq!(status["symbols_partial"], false);
    assert_eq!(status["symbols"], 5);
    let exact = run(&[
        "search",
        "symbols",
        "--repos",
        "alice/demo",
        "--name",
        "Serve",
    ]);
    assert_eq!(exact["symbols"].as_array().unwrap().len(), 1);
    assert_eq!(exact["symbols"][0]["name"], "Serve");

    let query = SearchSymbolsRequest {
        repos: vec![repo.clone(), "alice/demo".into()],
        query: "eRvE".into(),
        path: "src".into(),
        language: "rust".into(),
        kind: "function".into(),
        limit: 1,
        ..Default::default()
    };
    let first = call!(c, &alice, search_symbols, query.clone());
    assert!(!first.index_lag && !first.partial);
    assert!(first.truncated && !first.next_cursor.is_empty());
    assert_eq!(first.symbols.len(), 1);
    let hit = &first.symbols[0];
    assert_eq!(hit.repo, "alice/demo");
    assert_eq!(hit.path, "src/lib.rs");
    assert_eq!(hit.name, "Serve");
    assert_eq!(hit.line, 2);
    assert_eq!(hit.signature, "pub fn Serve() {}");
    assert_eq!(
        hit.oid,
        git2::Oid::hash_object(git2::ObjectType::Blob, RUST.as_bytes())
            .unwrap()
            .to_string()
    );
    assert!(
        hit.url.ends_with(&format!("src/lib.rs?ref={base}#L2")),
        "{}",
        hit.url
    );
    let next = SearchSymbolsRequest {
        cursor: first.next_cursor.clone(),
        ..query.clone()
    };
    let second = call!(c, &alice, search_symbols, next.clone());
    assert!(!second.truncated && second.next_cursor.is_empty());
    assert_eq!(second.symbols.len(), 1);
    assert_eq!(second.symbols[0].name, "ServeNext");
    rejected(
        &mut c,
        &alice,
        SearchSymbolsRequest {
            kind: "struct".into(),
            ..next.clone()
        },
        Code::Aborted,
    )
    .await;
    rejected(
        &mut c,
        &alice,
        SearchSymbolsRequest::default(),
        Code::InvalidArgument,
    )
    .await;
    for path in ["src_", "src%"] {
        let literal = SearchSymbolsRequest {
            path: path.into(),
            ..query.clone()
        };
        assert!(call!(c, &alice, search_symbols, literal).symbols.is_empty());
    }
    for word in ["pub", "function", "lib.rs", "_", "%"] {
        let intersection = SearchSymbolsRequest {
            name: "serve".into(),
            query: word.into(),
            ..query.clone()
        };
        assert!(
            call!(c, &alice, search_symbols, intersection)
                .symbols
                .is_empty()
        );
    }

    // 同一 blob 在新路径的语言由新后缀决定，文本文件变成代码也需要首次提取。
    let head = commit(
        &mut c,
        &alice,
        &repo,
        &base,
        &[
            ("src/app.ts", None),
            ("src/app.js", Some(SCRIPT)),
            ("src/note.txt", None),
            ("src/note.rs", Some(TEXT)),
            ("src/opaque.rs", Some("\0fn ServeBinary() {}")),
        ],
    )
    .await;
    let status = wait_for_index(&mut c, &alice, &repo, &head).await;
    assert!(status.symbols_partial);
    assert_eq!(status.symbols, 6);
    rejected(&mut c, &alice, next, Code::Aborted).await;
    let all = SearchSymbolsRequest {
        language: String::new(),
        limit: 20,
        ..query.clone()
    };
    let current = call!(c, &alice, search_symbols, all.clone());
    assert!(!current.index_lag && !current.truncated && current.partial);
    assert_eq!(current.symbols.len(), 4);
    assert!(
        current
            .symbols
            .iter()
            .all(|hit| hit.url.contains(&format!("?ref={head}#L")))
    );
    assert!(current.symbols.iter().any(|hit| hit.path == "src/app.js"
        && hit.language == "javascript"
        && hit.name == "ServeWeb"));
    assert!(
        current.symbols.iter().any(|hit| hit.path == "src/note.rs"
            && hit.language == "rust"
            && hit.name == "ServeText")
    );
    let old = call!(
        c,
        &alice,
        search_symbols,
        SearchSymbolsRequest {
            revision: base.clone(),
            ..all
        }
    );
    assert!(old.index_lag && !old.truncated && !old.partial);
    assert_eq!(old.symbols.len(), 3);
    assert!(
        old.symbols
            .iter()
            .any(|hit| hit.path == "src/app.ts" && hit.language == "typescript")
    );
    assert!(old.symbols.contains(hit));
    assert!(old.symbols.contains(&second.symbols[0]));
}

#[tokio::test]
async fn scopes_paths_and_revocation() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(&tmp.path().join("data")).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = create(&mut c, &alice, "demo").await;
    let other = create(&mut c, &alice, "other").await;
    let base = commit(
        &mut c,
        &alice,
        &repo,
        "",
        &[
            ("lib.rs", Some("fn Serve() {}\nfn ServeNext() {}\n")),
            ("private.rs", Some("fn ServeSecret() {}\n")),
        ],
    )
    .await;
    let other_head = commit(
        &mut c,
        &alice,
        &other,
        "",
        &[("lib.rs", Some("fn ServeOther() {}"))],
    )
    .await;
    wait_for_index(&mut c, &alice, &repo, &base).await;
    wait_for_index(&mut c, &alice, &other, &other_head).await;
    let query = SearchSymbolsRequest {
        query: "serve".into(),
        ..Default::default()
    };
    let owner = call!(c, &alice, search_symbols, query.clone());
    assert!(!owner.index_lag);
    assert_eq!(owner.symbols.len(), 4);
    let scoped = |scope: &str| TokenSpec {
        repo: repo.clone(),
        role: 1,
        scopes: vec![scope.into()],
        ..Default::default()
    };
    let read = call!(c, &alice, mint_token, scoped("code:read"));
    let visible = call!(c, &read.token, search_symbols, query.clone());
    assert_eq!(visible.symbols.len(), 3);
    assert!(visible.symbols.iter().all(|hit| hit.repo == "alice/demo"));
    let issues = call!(c, &alice, mint_token, scoped("issues:read"));
    rejected(&mut c, &issues.token, query.clone(), Code::PermissionDenied).await;
    assert!(
        call!(c, &bob, search_symbols, query.clone())
            .symbols
            .is_empty()
    );
    let grant = Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role: 1,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant.clone());
    assert_eq!(
        call!(c, &bob, search_symbols, query.clone()).symbols,
        visible.symbols
    );
    let cursor = call!(
        c,
        &bob,
        search_symbols,
        SearchSymbolsRequest {
            limit: 1,
            ..query.clone()
        }
    )
    .next_cursor;
    assert!(!cursor.is_empty());
    call!(
        c,
        &alice,
        set_path_rule,
        PathRule {
            repo: repo.clone(),
            pattern: "private.rs".into(),
            subject: "bob".into(),
            action: "read".into(),
            effect: "deny".into(),
            ..Default::default()
        }
    );
    let allowed = call!(c, &bob, search_symbols, query.clone());
    assert_eq!(allowed.symbols.len(), 2);
    assert!(allowed.symbols.iter().all(|hit| hit.path == "lib.rs"));
    assert!(!allowed.index_lag);
    rejected(
        &mut c,
        &bob,
        SearchSymbolsRequest {
            cursor,
            limit: 1,
            ..query.clone()
        },
        Code::Aborted,
    )
    .await;
    let head = commit(
        &mut c,
        &alice,
        &repo,
        &base,
        &[("README.md", Some("new revision"))],
    )
    .await;
    wait_for_index(&mut c, &alice, &repo, &head).await;
    let one = SearchSymbolsRequest {
        repos: vec![repo],
        ..query.clone()
    };
    let historical = call!(
        c,
        &bob,
        search_symbols,
        SearchSymbolsRequest {
            revision: base,
            ..one.clone()
        }
    );
    assert!(historical.index_lag);
    assert_eq!(historical.symbols, allowed.symbols);
    let page = SearchSymbolsRequest { limit: 1, ..one };
    let first = call!(c, &bob, search_symbols, page.clone());
    assert!(!first.next_cursor.is_empty());
    call!(c, &alice, set_collaborator, Grant { role: 0, ..grant });
    rejected(
        &mut c,
        &bob,
        SearchSymbolsRequest {
            cursor: first.next_cursor,
            ..page
        },
        Code::NotFound,
    )
    .await;
    assert!(call!(c, &bob, search_symbols, query).symbols.is_empty());
}

#[tokio::test]
async fn upgrade_v25_keeps_documents_and_falls_back_until_rebuild() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let alice = activate(&mut c).await;
    let repo = create(&mut c, &alice, "demo").await;
    let base = commit(
        &mut c,
        &alice,
        &repo,
        "",
        &[(
            "app.py",
            Some("def dispatch():\n    pass\ndef dispatch_next():\n    pass\n"),
        )],
    )
    .await;
    let before = wait_for_index(&mut c, &alice, &repo, &base).await;
    assert_eq!(before.symbols, 2);
    assert!(before.documents > 0);
    drop(c);
    drop(server);
    // 模拟格式 25 的已就绪文档索引，保留仓库、提交和已经完成的后台任务。
    let revert = "DROP TABLE search_symbols;
                  DROP INDEX search_documents_blob;
                  DROP TABLE organization_profiles;
                  ALTER TABLE search_index_revisions DROP COLUMN symbols_partial;
                  ALTER TABLE search_index_revisions DROP COLUMN symbols_ready;
                  DELETE FROM schema_migrations WHERE version>=26;";
    if root.join("postgres.id").exists() {
        let (db, connection) = tokio_postgres::connect(
            &env::var("OPENGIT_DATABASE_URL").unwrap(),
            tokio_postgres::NoTls,
        )
        .await
        .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let volume: String = db
            .query_one("SELECT value FROM settings WHERE key='volume'", &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(
            volume,
            fs::read_to_string(root.join("postgres.id")).unwrap()
        );
        db.batch_execute(&format!(
            "{revert} UPDATE settings SET value='25' WHERE key='version';"
        ))
        .await
        .unwrap();
    } else {
        rusqlite::Connection::open(root.join("meta.db"))
            .unwrap()
            .execute_batch(&format!("{revert} PRAGMA user_version=25;"))
            .unwrap();
    }
    let (server, mut c) = start(root).await;
    let status = call!(
        c,
        &alice,
        get_search_index_status,
        SearchIndexQuery {
            repo: repo.clone(),
            ..Default::default()
        }
    );
    let upgraded = &status.indexes[0];
    assert_eq!(upgraded.state, "ready");
    assert_eq!(upgraded.documents, before.documents);
    assert!(!upgraded.symbols_ready);
    assert_eq!(upgraded.symbols, 0);
    let query = SearchSymbolsRequest {
        name: "DISPATCH".into(),
        ..Default::default()
    };
    let fallback = call!(c, &alice, search_symbols, query.clone());
    assert!(fallback.index_lag && !fallback.partial);
    assert_eq!(fallback.symbols.len(), 1);
    assert_eq!(fallback.symbols[0].name, "dispatch");
    // 首次查询直接读 Git，翻页时同一提交的索引已经就绪。
    let page = SearchSymbolsRequest {
        query: "dispatch".into(),
        limit: 1,
        ..Default::default()
    };
    let first = call!(c, &alice, search_symbols, page.clone());
    assert!(first.index_lag && first.truncated && !first.next_cursor.is_empty());
    assert_eq!(first.symbols, fallback.symbols);
    call!(
        c,
        &alice,
        rebuild_search_index,
        SearchIndexRebuild {
            repo: repo.clone(),
            all: false
        }
    );
    let ready = wait_for_index(&mut c, &alice, &repo, &base).await;
    assert_eq!(ready.symbols, before.symbols);
    let next = call!(
        c,
        &alice,
        search_symbols,
        SearchSymbolsRequest {
            cursor: first.next_cursor,
            ..page
        }
    );
    assert!(!next.index_lag && !next.truncated && !next.partial);
    assert_eq!(next.symbols.len(), 1);
    assert_eq!(next.symbols[0].name, "dispatch_next");
    drop(c);
    drop(server);
    let (_server, mut c) = start(root).await;
    let persisted = call!(c, &alice, search_symbols, query);
    assert!(!persisted.index_lag && !persisted.partial);
    assert_eq!(persisted.symbols, fallback.symbols);
}
