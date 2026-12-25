// [INPUT]: 统一资源查询与知识协作索引测试 fixture
// [OUTPUT]: P1 索引回退与 P2-1a 相关性评分、稳定排序回归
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
