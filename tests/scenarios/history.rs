// [INPUT]: 隔离实例、离线 GitHub 和 JSONL 文件、真实 og 及 gRPC 客户端
// [OUTPUT]: 来源校验、父项编号与作者隔离、续传、整批回滚、权限、跨引擎与单仓恢复断言
// [POS]: 和讨论、Wiki、片段共享一次真实备份、恢复及停机校验
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::{Value, json};

pub(super) fn batch(repo: &str) -> HistoryBatch {
    let issue = HistoryRecord {
        kind: "issue".into(),
        external_id: "42".into(),
        author: "alice".into(),
        author_id: "900".into(),
        number: 1,
        created: 100,
        updated: 230,
        title: "external needle".into(),
        body: "@bob".into(),
        state: "open".into(),
        labels: vec!["bug".into()],
        milestone: "v1".into(),
        ..Default::default()
    };
    let comment = HistoryRecord {
        kind: "comment".into(),
        external_id: "42".into(),
        number: 1,
        created: 101,
        body: "original comment".into(),
        author: "bob".into(),
        ..Default::default()
    };
    HistoryBatch {
        repo: repo.into(),
        source: "github.com/org/demo".into(),
        records: vec![
            issue.clone(),
            comment.clone(),
            HistoryRecord {
                kind: "mr".into(),
                number: 5,
                head: "feature".into(),
                base: "main".into(),
                title: "PR".into(),
                ..issue
            },
            HistoryRecord {
                kind: "review".into(),
                number: 5,
                verdict: "approve".into(),
                ..comment
            },
        ],
    }
}

async fn create(c: &mut Client, token: &str) -> Repository {
    call!(
        c,
        token,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    )
}

#[tokio::test]
async fn collaboration_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let token = activate(&mut c).await;
    let repo = create(&mut c, &token).await.id;
    let local = call!(
        c,
        &token,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "local".into(),
            ..Default::default()
        }
    );
    assert_eq!(local.number, 1);
    let label = call!(
        c,
        &token,
        put_label,
        Label {
            repo: repo.clone(),
            name: "bug".into(),
            color: "ff0000".into(),
            ..Default::default()
        }
    );
    let imported = call!(c, &token, import_history, batch(&repo));
    assert_eq!((imported.imported, imported.skipped), (4, 0));
    assert_eq!(imported.mappings[0].local_number, 2);
    assert_eq!(imported.mappings[0].author_id, "900");
    assert_eq!(imported.mappings[1].local_number, 2);
    assert_eq!(imported.mappings[3].local_number, 3);
    forum::seed(&mut c, &token, &repo).await;
    wiki::seed(&mut c, &token, &repo).await;
    snippets::seed(&mut c, &token, &repo).await;
    drop(c);
    drop(server);
    let backup = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    for (op, path) in [("backup", &root), ("restore", &dest), ("verify", &dest)] {
        let mut cmd = Command::new(SERVER);
        if path == &dest {
            restored_database(&mut cmd);
        }
        assert!(
            cmd.env("OPENGIT_DATA", path)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .arg(op)
                .arg(&backup)
                .status()
                .unwrap()
                .success(),
            "{op}"
        );
    }
    let (_server, mut c) = start(&dest).await;
    forum::check(&mut c, SECRET, &repo).await;
    wiki::check(&mut c, SECRET, &repo).await;
    snippets::check(&mut c, SECRET, &repo).await;
    let mut stream = call!(c, SECRET, export, Repo { repo: repo.clone() });
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.message().await.unwrap() {
        bytes.extend(chunk.data);
    }
    let rows: Vec<Value> = std::str::from_utf8(&bytes)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    for (kind, expected) in [
        ("forum_categories", 1),
        ("forum_topics", 1),
        ("forum_replies", 2),
        ("wiki_revisions", 4),
        ("snippet_versions", 2),
        ("history_mappings", 4),
    ] {
        let matching = rows
            .iter()
            .filter(|r| r["type"] == kind)
            .collect::<Vec<_>>();
        assert_eq!(matching.len(), expected, "{kind}");
        if kind == "snippet_versions" {
            assert!(matching.iter().all(|r| r["data"]["repo"] == repo));
        }
    }
    let replay = call!(c, SECRET, import_history, batch(&repo));
    assert_eq!((replay.imported, replay.skipped), (0, 4));
    assert_eq!(replay.mappings, imported.mappings);
    let items = call!(
        c,
        SECRET,
        list_items,
        Filter {
            repo: repo.clone(),
            query: "needle".into(),
            ..Default::default()
        }
    )
    .items;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].author, "external:github.com/org/demo:alice");
    assert_eq!((items[0].created, items[0].updated), (100, 230));
    let key = |number| ItemKey {
        repo: repo.clone(),
        number,
    };
    assert_eq!(local, call!(c, SECRET, get_item, key(1)));
    assert!(call!(c, SECRET, list_comments, key(1)).comments.is_empty());
    let comments = call!(c, SECRET, list_comments, key(2)).comments;
    assert_eq!(comments.len(), 1);
    assert_eq!(comments[0].id, replay.mappings[1].local_id);
    assert_eq!(comments[0].body, "original comment");
    let reviews = call!(c, SECRET, list_reviews, key(3)).reviews;
    assert_eq!(reviews.len(), 1);
    assert_eq!(reviews[0].reviewer, "external:github.com/org/demo:bob");
    assert_eq!(
        c.merge_status(req(SECRET, key(3)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.update_item(req(
            SECRET,
            EditItem {
                repo: repo.clone(),
                number: 3,
                version: 1,
                state: Some("open".into()),
                ..Default::default()
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::FailedPrecondition
    );
    let meta = call!(c, SECRET, list_metadata, Repo { repo: repo.clone() });
    assert_eq!(meta.labels, [label]);
    assert_eq!(meta.milestones[0].name, "v1");
    let new = call!(
        c,
        SECRET,
        comment,
        Discussion {
            repo,
            number: 2,
            body: "next".into(),
            ..Default::default()
        }
    );
    assert!(new.id > comments[0].id);
}

#[tokio::test]
async fn conflict_is_atomic_and_admin_only() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = create(&mut c, &a).await;
    let repo = r.id.clone();
    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &a, set_collaborator, grant(5));
    let first = call!(c, &b, import_history, batch(&repo));
    let query = HistoryQuery {
        repo: repo.clone(),
        ..Default::default()
    };
    call!(c, &a, set_collaborator, grant(3));
    let limited = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 5,
            ..Default::default()
        }
    );
    for token in [&b, &limited.token] {
        assert_eq!(
            c.import_history(req(token, batch(&repo)))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.list_history_mappings(req(token, query.clone()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
    }
    let mut conflict = batch(&repo);
    conflict.records[0].number = 7;
    conflict.records[0].external_id = "other".into();
    conflict.records[1].body = "changed".into();
    assert_eq!(
        c.import_history(req(&a, conflict))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    assert_eq!(
        call!(c, &a, list_history_mappings, query.clone()).mappings,
        first.mappings
    );
    assert_eq!(
        call!(
            c,
            &a,
            list_items,
            Filter {
                repo: repo.clone(),
                ..Default::default()
            }
        )
        .items
        .len(),
        2
    );
    let mut other = batch(&repo);
    other.source = "org/other".into();
    let mut orphan = other.clone();
    orphan.records.remove(0);
    assert_eq!(
        c.import_history(req(&a, orphan)).await.unwrap_err().code(),
        Code::FailedPrecondition
    );
    let second = call!(c, &a, import_history, other);
    assert_eq!(second.mappings[1].local_number, 3);
    let current = call!(c, &a, get_repository, Repo { repo: repo.clone() });
    call!(
        c,
        &a,
        update_repository,
        RepoPatch {
            repo: repo.clone(),
            version: current.version,
            archived: Some(true),
            ..Default::default()
        }
    );
    assert_eq!(
        c.import_history(req(&a, batch(&repo)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(call!(c, &a, list_history_mappings, query).mappings.len(), 8);
}

#[tokio::test]
async fn cli_github_and_resume() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(&tmp.path().join("data")).await;
    let token = activate(&mut c).await;
    let repo = create(&mut c, &token).await.id;
    let run = |args: &[&str], ok: bool| -> Value {
        let out = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(tmp.path())
            .env("OPENGIT_CONFIG_DIR", tmp.path().join("config"))
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_TOKEN", &token)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["--json", "-R", "alice/demo", "repo"])
            .args(args)
            .output()
            .unwrap();
        assert_eq!(
            out.status.success(),
            ok,
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        if ok {
            serde_json::from_slice(&out.stdout).unwrap()
        } else {
            Value::Null
        }
    };
    let time = "2020-01-01T00:00:00Z";
    let user = json!({"login":"alice","id":23});
    let data = json!({
        "labels":[{"id":31,"name":"bug","color":"123abc"}],
        "milestones":[{"id":45,"title":"v1","state":"closed"}],
        "issues":[{"id":1,"number":23,"user":user,"created_at":time,"title":"Bug","labels":[{"name":"bug"}],"milestone":{"title":"v1"},"state":"open"},
            {"id":2,"number":24,"pull_request":{"url":"pr"}}],
        "pulls":[{"id":55,"number":24,"head":{"ref":"dev"},"base":{"ref":"main"},"title":"PR","state":"closed","merged_at":time,"created_at":time,"user":user}],
        "comments":[{"id":92,"issue_url":"https://api.github.com/repos/org/demo/issues/23?ref=/24","url":"https://api.github.com/repos/org/demo/issues/comments/92","created_at":time,"user":user,"body":"ok"}],
        "reviews":[{"id":99,"pull_request_url":"https://api.github.com/repos/org/demo/pulls/24/?page=2","url":"https://api.github.com/repos/org/demo/pulls/24/reviews/99","user":user,"state":"APPROVED","submitted_at":time}]
    });
    fs::write(tmp.path().join("data.json"), data.to_string()).unwrap();
    run(
        &[
            "import-history",
            "data.json",
            "--source",
            "github.com/wrong/repo",
            "--format",
            "github",
        ],
        false,
    );
    assert_eq!(run(&["import-status"], true), json!([]));
    let github = [
        "import-history",
        "data.json",
        "--source",
        "github.com/org/demo",
        "--format",
        "github",
        "--batch-size",
        "2",
    ];
    // 不能混入其他仓库的同号评论或评审。即使第一批完全合法，也应在提交前拒绝文件。
    for (group, key, path) in [
        ("comments", "url", "org/other/issues/comments/92"),
        ("reviews", "url", "org/other/pulls/24/reviews/99"),
        ("comments", "issue_url", "org/demo/issues/0?ref=/23"),
        ("comments", "issue_url", "org/demo/extra/issues/23"),
        ("reviews", "pull_request_url", "org/demo/pulls/-1?ref=/24"),
    ] {
        let mut invalid = data.clone();
        invalid[group][0][key] = json!(format!("https://api.github.com/repos/{path}"));
        fs::write(tmp.path().join("data.json"), invalid.to_string()).unwrap();
        run(&github, false);
        assert_eq!(run(&["import-status"], true), json!([]));
    }
    fs::write(tmp.path().join("data.json"), data.to_string()).unwrap();
    assert_eq!(
        run(&github, true),
        json!({"imported":6,"skipped":0,"batches":3})
    );
    assert_eq!(run(&github, true)["skipped"], 6);
    let children = run(&["import-status", "--after", "4"], true);
    assert_eq!(children[0]["original_number"], 23);
    assert_eq!(children[0]["local_number"], 1);
    assert_eq!(children[1]["original_number"], 24);
    assert_eq!(children[1]["local_number"], 2);
    let status = run(&["import-status", "--after", "2", "--limit", "2"], true);
    assert_eq!(status[0]["original_number"], 23);
    assert_eq!(status[0]["author_id"], "23");
    assert_eq!(status[0]["created"], 1577836800);
    assert_eq!(status[1]["external_id"], "55");
    assert_eq!(
        call!(
            c,
            &token,
            get_item,
            ItemKey {
                repo: repo.clone(),
                number: 2
            }
        )
        .state,
        "merged"
    );
    let jsonl = [
        "import-history",
        "data.jsonl",
        "--source",
        "self/team/repo",
        "--batch-size",
        "1",
    ];
    let first = r#"{"kind":"issue","external_id":"a","number":1,"created":100,"author":"alice","title":"ok","state":"open"}"#;
    let file = tmp.path().join("data.jsonl");
    fs::write(&file, format!("{first}\n{{\"bad\":2}}\n")).unwrap();
    run(&jsonl, false);
    let second = r#"{"kind":"comment","external_id":"b","number":1,"created":101,"author":"bob","body":"hi"}"#;
    fs::write(&file, format!("{first}\n{second}\n")).unwrap();
    assert_eq!(
        run(&jsonl, true),
        json!({"imported":1,"skipped":1,"batches":2})
    );
    let status = run(&["import-status", "--source", "self/team/repo"], true);
    assert_eq!(status.as_array().unwrap().len(), 2);
    assert_eq!(status[1]["local_number"], 3);
    assert_eq!(
        call!(c, &token, list_comments, ItemKey { repo, number: 3 }).comments[0].body,
        "hi"
    );
}
