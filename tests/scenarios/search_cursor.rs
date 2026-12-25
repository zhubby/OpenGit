// [INPUT]: 测试服务进程、空仓和两个含同一关键词的仓库、不同授权的账号与令牌
// [OUTPUT]: 冷热查询、数字偏移与签名游标续读一致性，以及分支变化、撤权和历史版本回归
// [POS]: discovery 场景下的跨仓分页与权限验证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

// 签发时刻不同会改变游标签名，逐项验证结果，再用两个游标续读核对位置。
fn assert_same_page(cold: &SearchResults, warm: &SearchResults) {
    assert_eq!(cold.hits, warm.hits);
    assert_eq!(cold.next, warm.next);
    assert_eq!(cold.truncated, warm.truncated);
    assert_eq!(cold.incomplete, warm.incomplete);
    for page in [cold, warm] {
        assert_eq!(page.truncated, !page.next_cursor.is_empty());
    }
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
    let warmed = call!(c, &a, search_code, query.clone());
    assert_same_page(&first, &warmed);
    for keyword in ["检", "fi", "不存在"] {
        let warm = CodeSearch {
            query: keyword.into(),
            ..query.clone()
        };
        let result = call!(c, &a, search_code, warm.clone());
        assert_eq!(result.hits.is_empty(), keyword == "不存在");
        assert_same_page(&result, &call!(c, &a, search_code, warm));
    }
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
    let resume = CodeSearch {
        cursor: first.next_cursor.clone(),
        ..query.clone()
    };
    for cursor in [first.next_cursor.clone(), warmed.next_cursor] {
        assert_eq!(
            call!(
                c,
                &a,
                search_code,
                CodeSearch {
                    cursor,
                    ..query.clone()
                }
            ),
            page
        );
    }
    let resource_query = SearchResourcesRequest {
        query: query.query.clone(),
        path: query.path.clone(),
        kinds: vec!["code".into()],
        limit: 1,
        ..Default::default()
    };
    let resource_first = call!(c, &a, search_resources, resource_query.clone());
    assert!(resource_first.truncated && !resource_first.next_cursor.is_empty());
    let resource_resume = SearchResourcesRequest {
        cursor: resource_first.next_cursor,
        ..resource_query
    };
    let resource_next = call!(c, &a, search_resources, resource_resume.clone());
    assert_eq!(resource_next.results[0].repo, page.hits[0].repo);
    assert!(!resource_next.truncated);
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
        c.search_code(req(&a, resume)).await.unwrap_err().code(),
        Code::Aborted
    );
    assert_eq!(
        c.search_resources(req(&a, resource_resume))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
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
