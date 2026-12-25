// [INPUT]: 真实 OpenGit 进程、gRPC 客户端和 Git 提交
// [OUTPUT]: 仓库去重、代码搜索、保存查询、版本比较和发布来源的行为回归
// [POS]: 签名游标、分页与撤权场景见 search_cursor.rs
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_proto::api::{
    CodeSearch, NewRepo, SavedSearch, SearchKey, SearchResourcesRequest, SearchResourcesRun,
    SearchRun, VersionComparisonQuery,
};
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
async fn saved_resource_search_round_trip_and_legacy_compatibility() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(&tmp.path().join("data")).await;
    let token = activate(&mut client).await;
    let repo = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "saved-resource".into(),
            ..Default::default()
        }
    );
    call!(
        client,
        &token,
        commit_file,
        FileChange {
            repo: repo.id.clone(),
            branch: "main".into(),
            path: "README.md".into(),
            message: "seed resource search".into(),
            content: b"saved-resource".to_vec(),
            ..Default::default()
        }
    );
    let condition = SearchResourcesRequest {
        query: "saved-resource".into(),
        kinds: vec!["repository".into()],
        repos: vec![repo.id.clone(), "alice/saved-resource".into()],
        revision: "HEAD".into(),
        limit: 200,
        ..Default::default()
    };
    let saved = call!(
        client,
        &token,
        save_search,
        SavedSearch {
            name: "resources".into(),
            resources: Some(condition),
            ..Default::default()
        }
    );
    assert_eq!(saved.version, 1);
    assert!(saved.search.is_none());
    let stored = call!(
        client,
        &token,
        get_saved_search,
        SearchKey {
            name: "resources".into()
        }
    );
    let resources = stored.resources.as_ref().expect("resource condition");
    assert_eq!(resources.repos, vec![repo.id.clone()]);
    assert_eq!(resources.limit, 0);
    let results = call!(
        client,
        &token,
        run_saved_resources_search,
        SearchResourcesRun {
            name: "resources".into(),
            limit: 10,
            ..Default::default()
        }
    );
    assert!(
        results
            .results
            .iter()
            .any(|item| item.repo == "alice/saved-resource")
    );
    assert_eq!(
        client
            .save_search(req(
                &token,
                SavedSearch {
                    name: "resources".into(),
                    resources: Some(SearchResourcesRequest {
                        query: "other".into(),
                        ..resources.clone()
                    }),
                    version: 0,
                    ..Default::default()
                }
            ))
            .await
            .unwrap_err()
            .code(),
        tonic::Code::AlreadyExists
    );

    let legacy = call!(
        client,
        &token,
        save_search,
        SavedSearch {
            name: "legacy".into(),
            search: Some(CodeSearch {
                repos: vec![repo.id],
                query: "saved-resource".into(),
                ..Default::default()
            }),
            ..Default::default()
        }
    );
    assert!(legacy.search.is_some());
    let legacy_results = call!(
        client,
        &token,
        run_saved_search,
        SearchRun {
            name: "legacy".into(),
            limit: 10,
            ..Default::default()
        }
    );
    assert!(!legacy_results.hits.is_empty());
}

#[tokio::test]
async fn anonymous_public_repository_reads_and_searches() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(&tmp.path().join("data")).await;
    let token = activate(&mut client).await;
    let public = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "anonymous-public".into(),
            public: true,
            ..Default::default()
        }
    );
    let private = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "anonymous-private".into(),
            ..Default::default()
        }
    );
    for (repo, function, marker) in [
        (&public, "PublicAnonymousNeedle", "public-anonymous-marker"),
        (
            &private,
            "PrivateAnonymousNeedle",
            "private-anonymous-marker",
        ),
    ] {
        call!(
            client,
            &token,
            commit_file,
            FileChange {
                repo: repo.id.clone(),
                branch: "main".into(),
                path: "src/search.rs".into(),
                message: "seed anonymous visibility".into(),
                content: format!("pub fn {function}() {{}} // {marker}\n").into_bytes(),
                ..Default::default()
            }
        );
    }

    let public_read = client
        .get_repository(Request::new(Repo {
            repo: public.id.clone(),
        }))
        .await
        .unwrap()
        .into_inner();
    assert!(public_read.public);
    let private_read = client
        .get_repository(Request::new(Repo {
            repo: private.id.clone(),
        }))
        .await
        .unwrap_err();
    assert_eq!(private_read.code(), Code::NotFound);

    let code = client
        .search_code(Request::new(CodeSearch {
            query: "public-anonymous-marker".into(),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(code.hits.len(), 1);
    assert_eq!(code.hits[0].repo, "alice/anonymous-public");
    let hidden = client
        .search_code(Request::new(CodeSearch {
            query: "private-anonymous-marker".into(),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    assert!(hidden.hits.is_empty());
    let explicit = client
        .search_resources(Request::new(SearchResourcesRequest {
            query: "private-anonymous-marker".into(),
            repos: vec![private.id.clone()],
            kinds: vec!["code".into()],
            ..Default::default()
        }))
        .await
        .unwrap_err();
    assert_eq!(explicit.code(), Code::NotFound);
    let write = client
        .create_repository(Request::new(NewRepo {
            name: "anonymous-write".into(),
            public: true,
            ..Default::default()
        }))
        .await
        .unwrap_err();
    assert_eq!(write.code(), Code::Unauthenticated);
}

#[path = "search_cursor.rs"]
mod search_cursor;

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

#[tokio::test]
async fn saved_search_permissions_and_versions() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "saved".into(),
            ..Default::default()
        }
    );
    call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.id.clone(),
            branch: "main".into(),
            path: "src/demo.txt".into(),
            message: "seed".into(),
            content: b"needle\nneedle again\n".to_vec(),
            ..Default::default()
        }
    );
    let condition = CodeSearch {
        repos: vec!["alice/saved".into(), repo.id.clone()],
        query: "needle".into(),
        path: "src".into(),
        after: -1,
        limit: 1,
        ..Default::default()
    };
    let missing = CodeSearch {
        after: 0,
        revision: "missing".into(),
        ..condition.clone()
    };
    assert_eq!(
        c.search_code(req(&alice, missing))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let input = SavedSearch {
        name: "TODO".into(),
        search: Some(condition.clone()),
        ..Default::default()
    };
    for invalid in [
        None,
        Some(CodeSearch {
            path: "../src".into(),
            ..condition.clone()
        }),
        Some(CodeSearch {
            revision: "refs/opengit/private".into(),
            ..condition.clone()
        }),
        Some(CodeSearch {
            revision: "x".repeat(600),
            ..condition.clone()
        }),
    ] {
        let invalid = SavedSearch {
            search: invalid,
            ..input.clone()
        };
        assert_eq!(
            c.save_search(req(&alice, invalid))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(
        c.save_search(req(&bob, input.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let saved = call!(c, &alice, save_search, input.clone());
    assert_eq!(saved.version, 1);
    assert_eq!(saved.name, "todo");
    let normalized = saved.search.as_ref().unwrap();
    assert_eq!(normalized.repos, std::slice::from_ref(&repo.id));
    assert_eq!((normalized.after, normalized.limit), (0, 0));
    assert_eq!(
        c.save_search(req(&alice, input.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    let key = SearchKey {
        name: saved.name.clone(),
    };
    let run = SearchRun {
        name: saved.name.clone(),
        limit: 1,
        ..Default::default()
    };
    assert_eq!(
        c.get_saved_search(req(&bob, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.delete_saved_search(req(&bob, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let restricted = call!(
        c,
        &alice,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["code:read".into(), "issues:write".into()],
            ..Default::default()
        }
    );
    assert_eq!(
        c.save_search(req(&restricted.token, input.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.run_saved_search(req(&restricted.token, run.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let page = call!(c, &alice, run_saved_search, run.clone());
    assert!(page.truncated && !page.incomplete);
    assert_eq!(page.hits[0].repo, "alice/saved");
    assert_eq!(page.hits[0].line, 1);
    let next = call!(
        c,
        &alice,
        run_saved_search,
        SearchRun {
            after: page.next,
            ..run.clone()
        }
    );
    assert!(!next.truncated);
    assert_eq!(next.hits[0].line, 2);
    let patch = SavedSearch {
        search: Some(CodeSearch {
            query: "again".into(),
            ..condition
        }),
        ..saved
    };
    let edited = call!(c, &alice, save_search, patch.clone());
    assert_eq!(edited.version, 2);
    assert_eq!(
        c.save_search(req(&alice, patch)).await.unwrap_err().code(),
        Code::Aborted
    );
    call!(
        c,
        &alice,
        update_repository,
        RepoPatch {
            repo: repo.id.clone(),
            version: repo.version,
            name: Some("renamed".into()),
            ..Default::default()
        }
    );
    drop(c);
    drop(server);
    let (_server, mut c) = start(&root).await;
    let renamed = call!(c, &alice, run_saved_search, run.clone());
    assert_eq!(renamed.hits[0].repo, "alice/renamed");
    assert_eq!(renamed.hits[0].line, 2);
    assert!(!renamed.truncated);
    let grant = Grant {
        repo: repo.id,
        login: "bob".into(),
        role: 1,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant.clone());
    let global = SavedSearch {
        name: "all".into(),
        search: Some(CodeSearch {
            query: "needle".into(),
            ..Default::default()
        }),
        ..Default::default()
    };
    let global = call!(c, &bob, save_search, global);
    let shared = call!(
        c,
        &bob,
        save_search,
        SavedSearch {
            version: 0,
            ..edited.clone()
        }
    );
    assert_eq!(shared.version, 1);
    assert_eq!(call!(c, &bob, run_saved_search, run.clone()), renamed);
    let first = call!(
        c,
        &bob,
        list_saved_searches,
        SearchPage {
            limit: 1,
            ..Default::default()
        }
    );
    assert_eq!(first.searches, std::slice::from_ref(&global));
    let last = call!(
        c,
        &bob,
        list_saved_searches,
        SearchPage {
            after: global.name.clone(),
            limit: 1
        }
    );
    assert_eq!(last.searches, [shared]);
    let all = SearchRun {
        name: global.name,
        ..Default::default()
    };
    assert_eq!(call!(c, &bob, run_saved_search, all.clone()).hits.len(), 2);
    call!(c, &alice, set_collaborator, Grant { role: 0, ..grant });
    assert_eq!(
        c.run_saved_search(req(&bob, run)).await.unwrap_err().code(),
        Code::NotFound
    );
    assert!(call!(c, &bob, run_saved_search, all).hits.is_empty());
    call!(c, &bob, delete_saved_search, key.clone());
    assert_eq!(call!(c, &alice, get_saved_search, key), edited);
}
