// [INPUT]: 真实 OpenGit 进程、gRPC 客户端和 Git 提交
// [OUTPUT]: 代码搜索、版本比较和发布来源的行为回归
// [POS]: 验证分页边界和撤权后的实时访问控制
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_proto::api::{CodeSearch, NewRepo, VersionComparisonQuery};
use std::fs;

#[tokio::test]
async fn discovery_search_compare_and_provenance() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut client) = start(&root).await;
    let token = activate(&mut client).await;
    let repo = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "search-demo".into(),
            readme: false,
            ..Default::default()
        }
    );
    let checkout = tmp.path().join("checkout");
    git(
        tmp.path(),
        &server.1,
        &token,
        &["init", "-b", "main", "checkout"],
        true,
    );
    fs::write(checkout.join("needle.txt"), "needle\nneedle again\n").unwrap();
    git(
        tmp.path(),
        &server.1,
        &token,
        &["-C", "checkout", "add", "."],
        true,
    );
    git(
        tmp.path(),
        &server.1,
        &token,
        &["-C", "checkout", "commit", "-m", "needle"],
        true,
    );
    let url = format!("opengit://{}/alice/search-demo", server.1);
    git(
        tmp.path(),
        &server.1,
        &token,
        &["-C", "checkout", "push", &url, "main"],
        true,
    );
    let first = call!(
        client,
        &token,
        search_code,
        CodeSearch {
            repos: vec![repo.id.clone()],
            query: "needle".into(),
            limit: 1,
            ..Default::default()
        }
    );
    assert_eq!(first.hits.len(), 1);
    assert!(first.truncated);
    let second = call!(
        client,
        &token,
        search_code,
        CodeSearch {
            repos: vec![repo.id.clone()],
            query: "needle".into(),
            after: first.next,
            ..Default::default()
        }
    );
    assert_eq!(second.hits.len(), 1);
    let comparison = call!(
        client,
        &token,
        compare_versions,
        VersionComparisonQuery {
            repo: repo.id.clone(),
            base: "".into(),
            head: "main".into(),
            ..Default::default()
        }
    );
    assert!(!comparison.commits.is_empty());
    assert!(
        comparison
            .files
            .iter()
            .any(|file| file.path == "needle.txt")
    );
    drop(client);
    drop(server);
}

#[tokio::test]
async fn visibility_and_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(&tmp.path().join("data")).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let mut repos = vec![];
    for name in ["empty", "first", "second"] {
        let repo = call!(
            c,
            &a,
            create_repository,
            NewRepo {
                name: name.into(),
                ..Default::default()
            }
        );
        if name == "empty" {
            continue;
        }
        let commit = call!(
            c,
            &a,
            commit_file,
            FileChange {
                repo: repo.id.clone(),
                branch: "main".into(),
                path: "src/test.rs".into(),
                message: name.into(),
                content: format!("{}检索 {name}", "字".repeat(800)).into_bytes(),
                ..Default::default()
            }
        );
        repos.push((repo.id, commit.oid));
    }
    let query = CodeSearch {
        query: "检索".into(),
        path: "src".into(),
        limit: 1,
        ..Default::default()
    };
    let first = call!(c, &a, search_code, query.clone());
    assert!(!first.incomplete && first.truncated);
    assert_eq!(first.hits[0].repo, "alice/first");
    assert!(first.hits[0].snippet.contains("检索 first"));
    let page = call!(
        c,
        &a,
        search_code,
        CodeSearch {
            after: first.next,
            ..query.clone()
        }
    );
    assert!(!page.truncated && !page.incomplete);
    assert_eq!(page.hits[0].repo, "alice/second");
    assert!(call!(c, &b, search_code, query.clone()).hits.is_empty());
    let grant = Grant {
        repo: repos[0].0.clone(),
        login: "bob".into(),
        role: 1,
        ..Default::default()
    };
    call!(c, &a, set_collaborator, grant.clone());
    assert_eq!(call!(c, &b, search_code, query.clone()).hits, first.hits);
    call!(c, &a, set_collaborator, Grant { role: 0, ..grant });
    assert!(call!(c, &b, search_code, query.clone()).hits.is_empty());
    let one = CodeSearch {
        repos: vec![repos[0].0.clone()],
        ..query.clone()
    };
    assert_eq!(
        c.search_code(req(&b, one.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let read = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            role: 1,
            repo: repos[0].0.clone(),
            scopes: vec!["code:read".into()],
            ..Default::default()
        }
    );
    let visible = call!(c, &read.token, search_code, query.clone());
    assert_eq!(visible.hits, first.hits);
    assert!(!visible.truncated);
    let next = call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: repos[0].0.clone(),
            branch: "main".into(),
            path: "src/test.rs".into(),
            message: "replace".into(),
            content: b"other".to_vec(),
            expected: repos[0].1.clone(),
            ..Default::default()
        }
    );
    assert!(call!(c, &read.token, search_code, query).hits.is_empty());
    assert_eq!(
        call!(
            c,
            &read.token,
            search_code,
            CodeSearch {
                revision: repos[0].1.clone(),
                ..one.clone()
            }
        )
        .hits,
        first.hits
    );
    assert_eq!(
        c.search_code(req(
            &a,
            CodeSearch {
                revision: "refs/opengit/private".into(),
                ..one
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::InvalidArgument
    );
    let compare = call!(
        c,
        &read.token,
        compare_versions,
        VersionComparisonQuery {
            repo: repos[0].0.clone(),
            base: repos[0].1.clone(),
            head: next.oid.clone(),
            path: "src".into(),
            ..Default::default()
        }
    );
    assert_eq!(compare.commits[0].oid, next.oid);
    assert_eq!(compare.commits.len(), 1);
    assert_eq!(compare.files[0].path, "src/test.rs");
    assert_eq!(
        (compare.files[0].additions, compare.files[0].deletions),
        (1, 1)
    );
}

#[tokio::test]
async fn release_sources() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(&tmp.path().join("data")).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "releases".into(),
            readme: true,
            ..Default::default()
        }
    )
    .id;
    let key = ReleaseKey {
        repo: repo.clone(),
        tag: "v2".into(),
    };
    let first = call!(
        c,
        &a,
        create_release,
        Release {
            repo: repo.clone(),
            tag: "v1".into(),
            ..Default::default()
        }
    );
    let head = call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "main".into(),
            path: "delta".into(),
            message: "add delta".into(),
            content: b"delta\n".to_vec(),
            expected: first.oid.clone(),
            ..Default::default()
        }
    )
    .oid;
    let page_query = VersionComparisonQuery {
        repo: repo.clone(),
        head: head.clone(),
        limit: 1,
        ..Default::default()
    };
    let page = call!(c, &a, compare_versions, page_query.clone());
    assert!(page.truncated && page.files_truncated);
    let last = call!(
        c,
        &a,
        compare_versions,
        VersionComparisonQuery {
            after: page.next,
            file_after: page.next_file,
            ..page_query
        }
    );
    assert!(!last.truncated && !last.files_truncated);
    assert_ne!(last.files[0].path, page.files[0].path);
    assert_eq!(last.commits[0].oid, first.oid);
    let mut draft = call!(
        c,
        &a,
        create_release,
        Release {
            repo: repo.clone(),
            tag: key.tag.clone(),
            draft: true,
            ..Default::default()
        }
    );
    let reader = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 1,
            scopes: vec![
                "code:read".into(),
                "releases:read".into(),
                "issues:read".into()
            ],
            ..Default::default()
        }
    );
    assert_eq!(
        c.generate_release_notes(req(&reader.token, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.get_release_provenance(req(&a, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let notes = call!(c, &a, generate_release_notes, key.clone());
    assert_eq!(notes.previous, "v1");
    assert_eq!(notes.target, head);
    assert_eq!(notes.commits.len(), 1);
    assert!(notes.body.contains("add delta") && !notes.body.contains("Initialize"));
    let asset = call!(
        c,
        &a,
        upload,
        tokio_stream::iter([
            Chunk {
                meta: Some(Asset {
                    repo: repo.clone(),
                    tag: key.tag.clone(),
                    name: "artifact".into(),
                    size: 3,
                    ..Default::default()
                }),
                ..Default::default()
            },
            Chunk {
                data: b"abc".to_vec(),
                ..Default::default()
            }
        ])
    );
    let service = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 1,
            service: true,
            scopes: vec!["checks:write".into()],
            ..Default::default()
        }
    );
    let check = call!(
        c,
        &service.token,
        report_check,
        Check {
            repo: repo.clone(),
            oid: head.clone(),
            name: "ci".into(),
            status: "success".into(),
            run: 1,
            ..Default::default()
        }
    );
    draft.body = notes.body.clone();
    draft.draft = false;
    call!(c, &a, update_release, draft);
    assert_eq!(
        call!(c, &reader.token, generate_release_notes, key.clone()),
        notes
    );
    let source = call!(c, &reader.token, get_release_provenance, key.clone());
    assert_eq!(source.oid, head);
    assert_eq!(source.tag_oid, head);
    assert_eq!(source.author, "alice");
    assert_eq!(source.assets, [asset]);
    assert_eq!(
        source.assets[0].sha256,
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(source.checks, [check]);
    assert!(!source.verified);
    let notes_only = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 1,
            scopes: vec!["code:read".into(), "releases:read".into()],
            ..Default::default()
        }
    );
    assert_eq!(
        call!(c, &notes_only.token, generate_release_notes, key.clone()),
        notes
    );
    assert_eq!(
        c.get_release_provenance(req(&notes_only.token, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let restricted = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo,
            role: 1,
            scopes: vec!["releases:read".into()],
            ..Default::default()
        }
    );
    assert_eq!(
        c.generate_release_notes(req(&restricted.token, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.get_release_provenance(req(&restricted.token, key))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
}
