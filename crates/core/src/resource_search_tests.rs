// [INPUT]: 隔离实例中的真实 Git 提交、统一资源查询与知识协作索引测试 fixture
// [OUTPUT]: 正式短链接、发布创建页与系统路径冲突、路径编码、混合分页、索引回退、路径过滤、部分结果标记与相关性排序回归
// [POS]: resource_search.rs 的测试模块内容
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::cell::{Cell, RefCell};
use tempfile::TempDir;

fn context<'a>(db: &'a Connection, root: &'a Path) -> Ctx<'a> {
    Ctx {
        db,
        root,
        user: String::new(),
        admin: false,
        scope: String::new(),
        permissions: Vec::new(),
        cap: 0,
        token: String::new(),
        token_expires: 0,
        service: false,
        resource: RefCell::new(String::new()),
        leases: RefCell::new(Vec::new()),
        journal: RefCell::new(String::new()),
        mail_queued: Cell::new(false),
        webhook_queued: Cell::new(false),
        app: None,
    }
}

fn fixture() -> R<(TempDir, Connection, Repository)> {
    let root = tempfile::tempdir()?;
    let mut db = Connection::local(root.path())?;
    crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
    db.execute(
        "INSERT INTO principals(name,kind) VALUES('alice','user')",
        [],
    )?;
    let repo = Repository {
        id: "repo".into(),
        owner: "alice".into(),
        name: "demo".into(),
        branch: "main".into(),
        description: "searchable repository".into(),
        role: 1,
        ..Default::default()
    };
    db.execute(
        "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?)",
        params![repo.id, repo.owner, repo.name, encode(&repo)?],
    )?;
    Ok((root, db, repo))
}

#[test]
fn search_urls_escape_only_actual_repository_conflicts() {
    for (owner, name, expected) in [
        ("api", "demo", "/~api/demo"),
        ("docs", "guide", "/~docs/guide"),
        ("users", "alice", "/~users/alice"),
        ("orgs", "infra", "/~orgs/infra"),
        ("repos", "demo", "/~repos/demo"),
        ("new", "import", "/~new/import"),
        ("organizations", "new", "/~organizations/new"),
        ("admin", "health", "/~admin/health"),
        ("account", "security", "/~account/security"),
        ("brand", "opengit-logo.png", "/~brand/opengit-logo.png"),
        ("licenses", "react-bits.md", "/~licenses/react-bits.md"),
        ("admin", "demo", "/admin/demo"),
        ("search", "demo", "/search/demo"),
        ("new", "demo", "/new/demo"),
    ] {
        let repo = Repository {
            owner: owner.into(),
            name: name.into(),
            ..Default::default()
        };
        let result = resource_from_index(&repo, "issue", 1, "", "", "", "");
        assert_eq!(result.repo, format!("{owner}/{name}"));
        assert_eq!(result.url, format!("{expected}/issues/1"));
        assert_eq!(result.href, result.url);
        assert_eq!(
            code_url(&result.repo, "a.rs", "abc", 3),
            format!("{expected}/tree/a.rs?ref=abc#L3")
        );
    }
}

#[test]
fn canonical_links_encode_segments_and_preserve_release_tag_slashes() {
    let repo = Repository {
        owner: "alice".into(),
        name: "demo".into(),
        ..Default::default()
    };
    for (kind, oid, path, suffix) in [
        ("repository", "", "", ""),
        ("issue", "", "", "/issues/7"),
        ("merge_request", "", "", "/pulls/7"),
        ("release", "new", "", "/releases/~new"),
        ("release", "new/build", "", "/releases/new/build"),
        (
            "release",
            "fix/1.0#中%",
            "",
            "/releases/fix/1.0%23%E4%B8%AD%25",
        ),
        (
            "wiki",
            "",
            "guide/安 装",
            "/wiki/guide/%E5%AE%89%20%E8%A3%85",
        ),
        ("snippet", "abc", "", "/snippets/abc"),
    ] {
        let result = resource_from_index(&repo, kind, 7, oid, path, "", "");
        assert_eq!(result.url, format!("/alice/demo{suffix}"));
        assert_eq!(result.href, result.url);
    }
}

#[test]
fn indexed_metadata_matches_current_rows_and_falls_back_when_stale() -> R<()> {
    let (root, db, repo) = fixture()?;
    let revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let item = Item {
        repo: repo.id.clone(),
        number: 7,
        kind: "issue".into(),
        title: "Indexed title".into(),
        body: "Indexed body".into(),
        ..Default::default()
    };
    db.execute(
        "INSERT INTO items(repo,number,body) VALUES(?,?,?)",
        params![repo.id, item.number, encode(&item)?],
    )?;
    db.execute(
        "INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content)
             VALUES(?,?, 'repository','',0,'',?,?,?)",
        params![
            repo.id,
            revision,
            format!("{}/{}", repo.owner, repo.name),
            repo.description,
            "repo"
        ],
    )?;
    db.execute(
        "INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content)
             VALUES(?,?, 'issue','',?,?,?, ?,?)",
        params![
            repo.id,
            revision,
            item.number,
            "",
            item.title,
            item.body,
            "issue"
        ],
    )?;
    let c = context(&db, root.path());
    let kinds = vec!["repository".into(), "issue".into()];
    let resources =
        indexed_metadata_resources(&c, &repo, revision, &kinds, "indexed")?.expect("fresh index");
    assert_eq!(resources.len(), 1);
    assert_eq!(resources[0].kind, "issue");
    assert_eq!(resources[0].number, item.number);

    db.execute(
        "UPDATE items SET body=? WHERE repo=? AND number=?",
        params![
            encode(&Item {
                title: "Changed title".into(),
                ..item.clone()
            })?,
            repo.id,
            item.number
        ],
    )?;
    let c = context(&db, root.path());
    assert!(indexed_metadata_resources(&c, &repo, revision, &kinds, "indexed")?.is_none());
    Ok(())
}

#[test]
fn indexed_wiki_and_shared_snippet_match_current_content() -> R<()> {
    let (root, db, repo) = fixture()?;
    let revision = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    let files = vec![SnippetFile {
        name: "main.rs".into(),
        content: "fn needle() {}".into(),
    }];
    let snippet_id = "0123456789abcdef0123456789abcdef";
    let snippet_body = encode(&files)?;
    db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                "guide/start",
                1_i64,
                1_i64,
                "Getting started",
                "Wiki needle",
                "alice",
                now(),
                "created",
                0_i64
            ],
        )?;
    db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                "guide/removed",
                1_i64,
                2_i64,
                "Removed",
                "hidden needle",
                "alice",
                now(),
                "created",
                0_i64
            ],
        )?;
    db.execute(
            "INSERT INTO wiki_revisions(repo,path,version,seq,title,body,author,updated,action,source_version)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                "guide/removed",
                2_i64,
                3_i64,
                "Removed",
                "",
                "alice",
                now(),
                "deleted",
                0_i64
            ],
        )?;
    db.execute(
        "INSERT INTO snippets(id,repo,owner,version,created) VALUES(?,?,?,?,?)",
        params![snippet_id, repo.id, "alice", 1_i64, now()],
    )?;
    db.execute(
        "INSERT INTO snippet_versions(snippet,version,title,editor,updated,body)
             VALUES(?,?,?,?,?,?)",
        params![
            snippet_id,
            1_i64,
            "Shared helper",
            "alice",
            now(),
            snippet_body
        ],
    )?;
    let private_id = "fedcba9876543210fedcba9876543210";
    db.execute(
        "INSERT INTO snippets(id,repo,owner,version,created) VALUES(?,NULL,?,?,?)",
        params![private_id, "alice", 1_i64, now()],
    )?;
    db.execute(
        "INSERT INTO snippet_versions(snippet,version,title,editor,updated,body)
             VALUES(?,?,?,?,?,?)",
        params![
            private_id,
            1_i64,
            "Private helper",
            "alice",
            now(),
            snippet_body
        ],
    )?;
    db.execute(
        "INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content)
             VALUES(?,?, 'wiki',?,?,?,?,?,?)",
        params![
            repo.id,
            revision,
            "guide/start",
            1_i64,
            "",
            "Getting started",
            "Wiki needle",
            "guide/start\nGetting started\nWiki needle"
        ],
    )?;
    let snippet_content = crate::search_index::snippet_content("Shared helper", &files);
    db.execute(
        "INSERT INTO search_documents(repo,revision,kind,path,number,oid,title,summary,content)
             VALUES(?,?, 'snippet','',?,?,?,?,?)",
        params![
            repo.id,
            revision,
            1_i64,
            snippet_id,
            "Shared helper",
            snippet_content.chars().take(512).collect::<String>(),
            snippet_content
        ],
    )?;
    let c = context(&db, root.path());
    let kinds = vec!["wiki".into(), "snippet".into()];
    let resources = resource_search_knowledge::indexed_knowledge_resources(
        &c, &repo, revision, &kinds, "needle",
    )?
    .expect("fresh knowledge index");
    assert_eq!(
        resources
            .iter()
            .map(|item| item.kind.as_str())
            .collect::<Vec<_>>(),
        ["wiki", "snippet"]
    );
    assert_eq!(resources[0].path, "guide/start");
    assert_eq!(resources[1].oid, snippet_id);
    assert_eq!(resources[0].url, "/alice/demo/wiki/guide/start");
    assert_eq!(
        resources[1].href,
        format!("/alice/demo/snippets/{snippet_id}")
    );
    let fallback =
        resource_search_knowledge::legacy_knowledge_resources(&c, &repo, &kinds, "needle")?;
    assert_eq!(resources, fallback);

    let title_match = resource_search_knowledge::indexed_knowledge_resources(
        &c,
        &repo,
        revision,
        &["wiki".into()],
        "getting",
    )?
    .expect("fresh title index");
    assert_eq!(title_match.len(), 1);
    assert_eq!(title_match[0].path, "guide/start");

    let path_match = resource_search_knowledge::indexed_knowledge_resources(
        &c,
        &repo,
        revision,
        &["wiki".into()],
        "guide/start",
    )?
    .expect("fresh path index");
    assert_eq!(path_match.len(), 1);
    assert_eq!(path_match[0].path, "guide/start");

    db.execute(
        "UPDATE wiki_revisions SET body=? WHERE repo=? AND path=? AND version=?",
        params!["changed", repo.id, "guide/start", 1_i64],
    )?;
    let c = context(&db, root.path());
    assert!(
        resource_search_knowledge::indexed_knowledge_resources(
            &c, &repo, revision, &kinds, "needle",
        )?
        .is_none()
    );
    Ok(())
}

#[test]
fn resource_ranking_weights_title_and_has_stable_ties() {
    let mut resources = vec![
        SearchResource {
            kind: "issue".into(),
            repo: "alice/demo".into(),
            number: 2,
            title: "A needle in the title".into(),
            summary: "body".into(),
            ..Default::default()
        },
        SearchResource {
            kind: "issue".into(),
            repo: "alice/demo".into(),
            number: 1,
            title: "body".into(),
            summary: "needle in the body".into(),
            ..Default::default()
        },
    ];
    resources.reverse();
    let ranked = rank_resources(resources, "needle");
    assert_eq!(ranked[0].number, 2);
    assert!(ranked[0].score > ranked[1].score);

    let tied = rank_resources(
        vec![
            SearchResource {
                kind: "wiki".into(),
                repo: "z/demo".into(),
                path: "z".into(),
                title: "needle".into(),
                ..Default::default()
            },
            SearchResource {
                kind: "wiki".into(),
                repo: "a/demo".into(),
                path: "a".into(),
                title: "needle".into(),
                ..Default::default()
            },
        ],
        "needle",
    );
    assert_eq!(tied[0].repo, "a/demo");
}

#[test]
fn search_query_supports_phrases_and_exclusions() -> R<()> {
    let query = parse_search_query("stream \"last event\" -legacy")?;
    assert_eq!(query.required, vec!["stream", "last event"]);
    assert_eq!(query.excluded, vec!["legacy"]);
    assert!(matches_search_query(
        "stream \"last event\" -legacy",
        "Stream reconnects from the last event"
    )?);
    assert!(!matches_search_query(
        "stream \"last event\" -legacy",
        "Stream reconnects from the last event in a legacy client"
    )?);
    assert!(parse_search_query("\"unterminated").is_err());
    Ok(())
}

fn with_search_instance(test: impl FnOnce(&Ctx<'_>) -> R<()>) -> R<()> {
    let root = tempfile::tempdir()?;
    let app = App::open(root.path())?;
    let db = Connection::local(&app.root)?;
    db.execute(
        "INSERT INTO principals(name,kind) VALUES('alice','user')",
        [],
    )?;
    let alice = Ctx {
        user: "alice".into(),
        cap: 5,
        app: Some(&app),
        ..auth(&db, &app.root, "")?
    };
    test(&alice)
}

fn code_repo(c: &Ctx, name: &str, indexed: bool) -> R<Repository> {
    let repo = crate::repos::create_repository(
        c,
        NewRepo {
            name: name.into(),
            ..Default::default()
        },
    )?;
    let commit = crate::code::commit_files(
        c,
        FileBatch {
            files: [
                (
                    "src/app.rs",
                    "needle from OpenGit\nneedle legacy from OpenGit",
                ),
                ("src/private.rs", "needle secret"),
            ]
            .into_iter()
            .map(|(path, text)| FileChange {
                repo: repo.id.clone(),
                branch: repo.branch.clone(),
                path: path.into(),
                content: text.as_bytes().to_vec(),
                message: "seed search".into(),
                ..Default::default()
            })
            .collect(),
        },
    )?;
    fs::remove_file(c.root.join("pending").join(&repo.id))?;
    if indexed {
        crate::search_index::begin(c, &repo, &commit.oid, true)?.expect("current default branch");
        crate::search_index::build(c, &repo, &commit.oid, None)?;
    }
    Ok(repo)
}

#[test]
fn partial_issue_fallback_survives_metadata_and_code_pages() -> R<()> {
    with_search_instance(|c| {
        let repo = code_repo(c, "mixed", false)?;
        for number in 1..=201 {
            let item = Item {
                repo: repo.id.clone(),
                number,
                kind: "issue".into(),
                title: if matches!(number, 1 | 2 | 201) {
                    "needle"
                } else {
                    "other"
                }
                .into(),
                ..Default::default()
            };
            c.db.execute(
                "INSERT INTO items(repo,number,body) VALUES(?,?,?)",
                params![repo.id, number, encode(&item)?],
            )?;
        }
        let mut request = SearchResourcesRequest {
            query: "needle".into(),
            kinds: vec!["issue".into(), "code".into()],
            limit: 1,
            ..Default::default()
        };
        for (kind, line) in [
            ("issue", 1),
            ("issue", 2),
            ("code", 1),
            ("code", 2),
            ("code", 1),
        ] {
            let page = search_resources(c, request.clone())?;
            assert!(page.index_lag && page.partial, "{page:?}");
            assert_eq!(page.results.len(), 1);
            assert_eq!(page.results[0].kind, kind);
            assert_eq!(page.results[0].number, line);
            assert_eq!(page.truncated, !page.next_cursor.is_empty());
            request.cursor = page.next_cursor;
        }
        assert!(request.cursor.is_empty());
        Ok(())
    })
}

#[test]
fn structured_code_search_matches_before_and_after_indexing() -> R<()> {
    with_search_instance(|c| {
        let repo = code_repo(c, "phrases", false)?;
        let request = SearchResourcesRequest {
            query: "NEEDLE \"from opengit\" -legacy".into(),
            kinds: vec!["code".into()],
            repos: vec![repo.id.clone()],
            ..Default::default()
        };
        let before = search_resources(c, request.clone())?;
        assert_eq!(before.results.len(), 1);
        assert_eq!(before.results[0].number, 1);
        let revision = git::resolve(&git::path(c, &repo), "HEAD")?;
        crate::search_index::begin(c, &repo, &revision, true)?.expect("current default branch");
        crate::search_index::build(c, &repo, &revision, None)?;
        let after = search_resources(c, request)?;
        assert_eq!(before.results, after.results);
        assert!(!after.partial && !after.truncated);
        Ok(())
    })
}

#[test]
fn mixed_index_pages_preserve_order_and_apply_rules_per_repo() -> R<()> {
    with_search_instance(|c| {
        let first = code_repo(c, "first", true)?;
        let second = code_repo(c, "second", false)?;
        let third = code_repo(c, "third", true)?;
        let last = code_repo(c, "last", true)?;
        crate::path_rules::set_path_rule(
            c,
            PathRule {
                repo: third.id.clone(),
                pattern: "src/private.rs".into(),
                action: "read".into(),
                effect: "deny".into(),
                ..Default::default()
            },
        )?;
        let mut request = SearchResourcesRequest {
            query: "needle".into(),
            kinds: vec!["code".into()],
            repos: vec![
                last.id.clone(),
                third.id,
                second.id,
                first.id,
                "alice/first".into(),
            ],
            limit: 2,
            ..Default::default()
        };
        let mut hits = Vec::new();
        for index in 0..6 {
            let page = search_resources(c, request.clone())?;
            for hit in &page.results {
                assert_eq!(
                    hit.url,
                    format!(
                        "/{}/tree/{}?ref={}#L{}",
                        hit.repo, hit.path, hit.oid, hit.number
                    )
                );
                assert_eq!(hit.href, hit.url);
            }
            // 首页与下一条候选均来自第一仓的索引，后续页才需要回退扫描。
            assert_eq!(page.index_lag, index > 0);
            assert_eq!(page.truncated, !page.next_cursor.is_empty());
            assert!(!page.partial);
            hits.extend(
                page.results
                    .into_iter()
                    .map(|hit| (hit.repo, hit.path, hit.number)),
            );
            request.cursor = page.next_cursor;
            if !page.truncated {
                break;
            }
        }
        assert!(request.cursor.is_empty());
        let mut expected = Vec::new();
        for name in ["first", "second", "third", "last"] {
            let repo = format!("alice/{name}");
            expected.push((repo.clone(), "src/app.rs".to_owned(), 1));
            expected.push((repo.clone(), "src/app.rs".to_owned(), 2));
            if name != "third" {
                expected.push((repo, "src/private.rs".to_owned(), 1));
            }
        }
        assert_eq!(hits, expected);
        let all = search_resources(
            c,
            SearchResourcesRequest {
                limit: 200,
                repos: Vec::new(),
                ..request
            },
        )?;
        assert!(all.index_lag);
        assert_eq!(all.results.len(), expected.len());
        Ok(())
    })
}

#[test]
fn release_projection_and_draft_visibility_match_after_indexing() -> R<()> {
    with_search_instance(|c| {
        let repo = code_repo(c, "release-search", false)?;
        for (tag, draft) in [("v1", false), ("v2", true)] {
            let release = Release {
                repo: repo.id.clone(),
                tag: tag.into(),
                draft,
                name: "stable".into(),
                body: "needle".into(),
                ..Default::default()
            };
            c.db.execute(
                "INSERT INTO releases(repo,tag,body) VALUES(?,?,?)",
                params![repo.id, tag, encode(&release)?],
            )?;
        }
        let request = SearchResourcesRequest {
            query: "needle".into(),
            kinds: vec!["release".into()],
            repos: vec![repo.id.clone()],
            ..Default::default()
        };
        let before = search_resources(c, request.clone())?;
        assert_eq!(before.results.len(), 2);
        assert!(before.index_lag);
        let phrase = SearchResourcesRequest {
            query: "\"stable needle\"".into(),
            ..request.clone()
        };
        let before_phrase = search_resources(c, phrase.clone())?;
        let revision = git::resolve(&git::path(c, &repo), "HEAD")?;
        crate::search_index::begin(c, &repo, &revision, true)?.expect("current default branch");
        crate::search_index::build(c, &repo, &revision, None)?;
        let after = search_resources(c, request.clone())?;
        assert!(!after.index_lag);
        assert_eq!(before.results, after.results);
        assert_eq!(before_phrase.results, search_resources(c, phrase)?.results);
        let reader = Repository { role: 1, ..repo };
        let visible =
            indexed_metadata_resources(c, &reader, &revision, &request.kinds, &request.query)?
                .expect("fresh index");
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].oid, "v1");
        Ok(())
    })
}
