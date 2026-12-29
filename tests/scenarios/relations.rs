// [INPUT]: 真实 OpenGit 和 og 进程、独立测试用户和私有仓库
// [OUTPUT]: 指派候选、标签写入保护、多人指派、关系图约束、跨仓授权与历史兼容回归
// [POS]: 仅使用回环服务和临时目录
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::{Value, json};

async fn create(c: &mut Client, token: &str, name: &str, count: i64) -> Repository {
    let repo = call!(
        c,
        token,
        create_repository,
        NewRepo {
            name: name.into(),
            ..Default::default()
        }
    );
    for n in 1..=count {
        call!(
            c,
            token,
            create_issue,
            NewItem {
                repo: repo.id.clone(),
                title: format!("task {n}"),
                ..Default::default()
            }
        );
    }
    repo
}

async fn grant(c: &mut Client, token: &str, repo: &str, role: i64) {
    call!(
        c,
        token,
        set_collaborator,
        Grant {
            repo: repo.into(),
            login: "bob".into(),
            role,
            ..Default::default()
        }
    );
}

#[tokio::test]
async fn assignments_and_legacy_edits() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(&tmp.path().join("data")).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = create(&mut c, &a, "demo", 1).await.id;
    let key = ItemKey {
        repo: repo.clone(),
        number: 1,
    };
    let assign = Assignment {
        repo: repo.clone(),
        number: 1,
        version: 1,
        assignees: vec!["alice".into(), "bob".into()],
    };
    assert_eq!(
        c.set_assignees(req(&a, assign.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    grant(&mut c, &a, &repo, 1).await;
    assert_eq!(
        c.set_assignees(req(&b, assign.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    for invalid in [
        vec!["bob".into(), "bob".into()],
        vec![String::new()],
        vec!["alice".into(); 33],
    ] {
        assert_eq!(
            c.set_assignees(req(
                &a,
                Assignment {
                    assignees: invalid,
                    ..assign.clone()
                }
            ))
            .await
            .unwrap_err()
            .code(),
            Code::InvalidArgument
        );
    }
    let updated = call!(c, &a, set_assignees, assign.clone());
    assert_eq!(updated.assignee, "alice");
    assert_eq!(updated.assignees, ["alice", "bob"]);
    assert_eq!(
        c.set_assignees(req(&a, assign)).await.unwrap_err().code(),
        Code::Aborted
    );
    let filter = Filter {
        repo: repo.clone(),
        assignee: "bob".into(),
        ..Default::default()
    };
    assert_eq!(
        call!(c, &b, list_items, filter.clone()).items,
        std::slice::from_ref(&updated)
    );
    let notices = call!(c, &b, list_notifications, Inbox::default()).notifications;
    assert!(notices.iter().any(|n| {
        n.event
            .as_ref()
            .is_some_and(|e| e.action == "issue.assigned")
    }));
    let edit = EditItem {
        repo: repo.clone(),
        number: 1,
        version: updated.version,
        title: Some("edited".into()),
        ..Default::default()
    };
    let edited = call!(c, &a, update_item, edit.clone());
    assert_eq!(edited.assignees, ["alice", "bob"]);
    let legacy = call!(
        c,
        &a,
        update_item,
        EditItem {
            assignee: Some("alice".into()),
            version: edited.version,
            ..edit
        }
    );
    assert_eq!(legacy.assignees, ["alice"]);
    assert!(call!(c, &a, list_items, filter).items.is_empty());
    assert_eq!(call!(c, &b, get_item, key), legacy);
}

#[tokio::test]
async fn graph_and_cross_repo_permissions() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(&tmp.path().join("data")).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let source = create(&mut c, &a, "demo", 3).await;
    let target = create(&mut c, &a, "hidden", 1).await;
    grant(&mut c, &a, &source.id, 2).await;
    let edge = |number, kind: &str, other| IssueRelation {
        repo: source.id.clone(),
        number,
        relation: kind.into(),
        other,
        ..Default::default()
    };
    let key = ItemKey {
        repo: source.id.clone(),
        number: 2,
    };
    let sub = edge(1, "subtask", 2);
    call!(c, &b, set_relation, sub.clone());
    call!(c, &b, set_relation, sub);
    let cross = IssueRelation {
        target: target.id.clone(),
        ..edge(2, "depends-on", 1)
    };
    assert_eq!(
        c.set_relation(req(&b, cross.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    grant(&mut c, &a, &target.id, 1).await;
    assert_eq!(
        c.set_relation(req(&b, cross.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    grant(&mut c, &a, &target.id, 2).await;
    call!(c, &b, set_relation, cross.clone());
    let back = IssueRelation {
        repo: target.id.clone(),
        target: source.id.clone(),
        ..edge(1, "depends-on", 1)
    };
    for invalid in [back, edge(3, "subtask", 2), edge(2, "subtask", 1)] {
        assert_eq!(
            c.set_relation(req(&b, invalid)).await.unwrap_err().code(),
            Code::FailedPrecondition
        );
    }
    for invalid in [edge(1, "related", 1), edge(1, "unknown", 2)] {
        assert_eq!(
            c.set_relation(req(&b, invalid)).await.unwrap_err().code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(call!(c, &b, list_relations, key.clone()).relations.len(), 2);
    let other = ItemKey {
        repo: target.id.clone(),
        number: 1,
    };
    assert_eq!(
        call!(c, &b, list_relations, other).relations,
        std::slice::from_ref(&cross)
    );
    let read = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: source.id.clone(),
            role: 2,
            scopes: vec!["issues:read".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(
        call!(c, &read, list_relations, key.clone()).relations.len(),
        1
    );
    assert_eq!(
        c.set_relation(req(&read, edge(2, "related", 3)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    grant(&mut c, &a, &target.id, 0).await;
    let links = call!(c, &b, list_relations, key.clone()).relations;
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].target, source.id);
    let timeline = call!(c, &b, timeline, key.clone()).events;
    assert!(
        !serde_json::to_string(&timeline)
            .unwrap()
            .contains(&target.id)
    );
    let remove = IssueRelation {
        remove: true,
        ..cross
    };
    assert_eq!(
        c.set_relation(req(&b, remove.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(c, &a, set_relation, remove);
    call!(c, &b, set_relation, edge(2, "related", 3));
    call!(c, &b, set_relation, edge(3, "related", 2));
    assert_eq!(call!(c, &b, list_relations, key.clone()).relations.len(), 2);
    call!(
        c,
        &b,
        set_relation,
        IssueRelation {
            remove: true,
            ..edge(3, "related", 2)
        }
    );
    assert_eq!(call!(c, &b, list_relations, key.clone()).relations.len(), 1);
    call!(
        c,
        &a,
        update_repository,
        RepoPatch {
            repo: source.id.clone(),
            version: source.version,
            archived: Some(true),
            ..Default::default()
        }
    );
    assert_eq!(
        c.set_relation(req(&a, edge(2, "related", 3)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
}

#[tokio::test]
async fn og_issue_relations() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(&tmp.path().join("data")).await;
    let a = activate(&mut c).await;
    invite(&mut c, &a).await;
    let repo = create(&mut c, &a, "demo", 1).await;
    create(&mut c, &a, "other", 1).await;
    grant(&mut c, &a, &repo.id, 1).await;
    let issue = |args: &[&str]| -> Value {
        let output = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(tmp.path())
            .env_clear()
            .env("HOME", tmp.path())
            .env("OPENGIT_TOKEN", &a)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["--json", "-R", "alice/demo", "issue"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    };
    assert_eq!(
        issue(&["create", "-t", "plan", "-a", "alice,bob"])["assignees"],
        json!(["alice", "bob"])
    );
    assert_eq!(issue(&["assign", "2", "bob", "alice"])["assignee"], "bob");
    assert_eq!(issue(&["list", "-a", "alice"])[0]["number"], 2);
    assert_eq!(issue(&["assign", "2", "--clear"])["assignees"], json!([]));
    assert_eq!(issue(&["view", "2"])["assignee"], "");
    issue(&["link", "2", "subtask", "1"]);
    issue(&["link", "2", "related", "1", "--target", "alice/other"]);
    assert_eq!(issue(&["relations", "2"]).as_array().unwrap().len(), 2);
    issue(&[
        "link",
        "2",
        "related",
        "1",
        "--target",
        "alice/other",
        "--remove",
    ]);
    assert_eq!(issue(&["relations", "2"])[0]["relation"], "subtask");
}

#[tokio::test]
async fn legacy_sqlite_rows_without_assignees() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    let repo = create(&mut c, &a, "demo", 0).await.id;
    let original = call!(
        c,
        &a,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "legacy".into(),
            assignee: "alice".into(),
            ..Default::default()
        }
    );
    assert_eq!(original.assignees, ["alice"]);
    // 只有 SQLite 的临时卷能直接构造旧记录。PostgreSQL 保留单人创建的检查。
    if !root.join("meta.db").exists() {
        return;
    }
    drop(c);
    drop(server);
    let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
    db.execute_batch(
        "DELETE FROM assignees; UPDATE items SET body=json_remove(body,'$.assignees');",
    )
    .unwrap();
    drop(db);
    let (_server, mut c) = start(&root).await;
    let key = ItemKey {
        repo: repo.clone(),
        number: 1,
    };
    assert_eq!(call!(c, &a, get_item, key), original);
    let filter = Filter {
        repo: repo.clone(),
        assignee: "alice".into(),
        ..Default::default()
    };
    assert_eq!(call!(c, &a, list_items, filter.clone()).items, [original]);
    let cleared = call!(
        c,
        &a,
        set_assignees,
        Assignment {
            repo,
            number: 1,
            version: 1,
            assignees: vec![]
        }
    );
    assert!(cleared.assignee.is_empty());
    assert!(call!(c, &a, list_items, filter).items.is_empty());
}

#[tokio::test]
async fn issue_picker_visibility_paging_and_label_preconditions() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let owner = activate(&mut c).await;
    let reader = invite(&mut c, &owner).await;
    let repo = create(&mut c, &owner, "picker", 0).await.id;
    let mut query = IssueAssigneeQuery {
        repo: repo.clone(),
        limit: 1,
        ..Default::default()
    };
    let first = call!(c, &owner, list_issue_assignees, query.clone());
    assert_eq!(first.logins, ["alice"]);
    assert!(first.next_after.is_empty());
    grant(&mut c, &owner, &repo, 1).await;
    assert_eq!(
        c.list_issue_assignees(req(&reader, query.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let first = call!(c, &owner, list_issue_assignees, query.clone());
    assert_eq!(first.next_after, "alice");
    query.after = first.next_after;
    let second = call!(c, &owner, list_issue_assignees, query.clone());
    assert_eq!(second.logins, ["bob"]);
    assert!(second.next_after.is_empty());
    query.after.clear();
    query.query = "OB".into();
    let matched = call!(c, &owner, list_issue_assignees, query.clone());
    assert_eq!(matched.logins, ["bob"]);
    call!(
        c,
        &owner,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    let disabled = call!(c, &owner, list_issue_assignees, query);
    assert!(disabled.logins.is_empty());

    let mut label = Label {
        repo: repo.clone(),
        name: "bug, ui".into(),
        color: "aabbcc".into(),
        expected_exists: Some(false),
        ..Default::default()
    };
    let initial = call!(c, &owner, put_label, label.clone());
    assert_eq!(initial.expected_exists, None);
    label.color = "ddeeff".into();
    assert_eq!(
        c.put_label(req(&owner, label.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        call!(c, &owner, list_metadata, Repo { repo }).labels,
        [initial]
    );
    label.expected_exists = Some(true);
    label.remove = true;
    call!(c, &owner, put_label, label.clone());
    label.remove = false;
    assert_eq!(
        c.put_label(req(&owner, label)).await.unwrap_err().code(),
        Code::NotFound
    );
}
