// [INPUT]: 临时仓库、双账号、受限令牌和 og 进程
// [OUTPUT]: 只写令牌回执、讨论分类、回复、采纳、分页、撤权、归档与恢复回归
// [POS]: 运行真实服务，供跨数据库恢复场景复用种子和回读
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn topic_input(repo: &str) -> NewForumTopic {
    NewForumTopic {
        repo: repo.into(),
        category: "帮助".into(),
        title: "如何验证备份？".into(),
        body: "数据库迁移后检查数据".into(),
    }
}

fn response(repo: &str, topic: i64) -> NewForumReply {
    NewForumReply {
        repo: repo.into(),
        topic,
        reply_to: 0,
        body: "恢复到空目录，再执行 verify".into(),
    }
}

fn patch(t: &ForumTopic) -> ForumTopicPatch {
    ForumTopicPatch {
        repo: t.repo.clone(),
        id: t.id,
        version: t.version,
        ..Default::default()
    }
}

pub(super) async fn seed(c: &mut Client, token: &str, repo: &str) {
    call!(
        c,
        token,
        create_forum_category,
        ForumCategory {
            repo: repo.into(),
            name: "帮助".into()
        }
    );
    let t = call!(c, token, create_forum_topic, topic_input(repo));
    let first = call!(c, token, create_forum_reply, response(repo, t.id));
    let second = call!(
        c,
        token,
        create_forum_reply,
        NewForumReply {
            reply_to: first.id,
            body: "验证通过".into(),
            ..response(repo, t.id)
        }
    );
    let t = call!(
        c,
        token,
        update_forum_topic,
        ForumTopicPatch {
            answer: Some(second.id),
            version: 3,
            ..patch(&t)
        }
    );
    call!(
        c,
        token,
        update_forum_topic,
        ForumTopicPatch {
            closed: Some(true),
            ..patch(&t)
        }
    );
}

pub(super) async fn check(c: &mut Client, token: &str, repo: &str) {
    let categories = call!(c, token, list_forum_categories, Repo { repo: repo.into() }).categories;
    assert!(categories.iter().any(|item| item.name == "帮助"));
    let topics = call!(
        c,
        token,
        list_forum_topics,
        ForumQuery {
            repo: repo.into(),
            category: "帮助".into(),
            query: "VeriFy".into(),
            closed: Some(true),
            ..Default::default()
        }
    )
    .topics;
    assert_eq!(topics.len(), 1);
    let t = &topics[0];
    assert_eq!(t.version, 5);
    assert!(t.closed);
    assert_eq!(t.body, topic_input(repo).body);
    let replies = call!(
        c,
        token,
        list_forum_replies,
        ForumReplyQuery {
            repo: repo.into(),
            topic: t.id,
            ..Default::default()
        }
    )
    .replies;
    assert_eq!(replies.len(), 2);
    assert_eq!(replies[1].id, t.answer);
    assert_eq!(replies[1].reply_to, replies[0].id);
    assert_eq!(replies[1].body, "验证通过");
}

async fn notified(c: &mut Client, token: &str, action: &str) -> bool {
    call!(c, token, list_notifications, Inbox::default())
        .notifications
        .iter()
        .filter_map(|n| n.event.as_ref())
        .any(|e| e.action == action)
}

#[tokio::test]
async fn forum_permissions_and_answers() {
    let dir = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(dir.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let r = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let repo = "alice/demo";
    let grant = Grant {
        repo: repo.into(),
        login: "bob".into(),
        role: 1,
        ..Default::default()
    };
    let cat = ForumCategory {
        repo: repo.into(),
        name: "帮助".into(),
    };
    assert_eq!(
        c.list_forum_categories(req(&bob, Repo { repo: repo.into() }))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(c, &alice, set_collaborator, grant.clone());
    assert_eq!(
        c.create_forum_category(req(&bob, cat.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.create_forum_topic(req(&alice, topic_input(repo)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(c, &alice, create_forum_category, cat.clone());
    for body in [" \n".to_owned(), "x".repeat(65537), "x\0y".to_owned()] {
        let invalid = NewForumTopic {
            body,
            ..topic_input(repo)
        };
        assert_eq!(
            c.create_forum_topic(req(&bob, invalid))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    assert!(
        call!(
            c,
            &bob,
            list_forum_topics,
            ForumQuery {
                repo: repo.into(),
                ..Default::default()
            }
        )
        .topics
        .is_empty()
    );
    let input = NewForumTopic {
        body: "@alice 请帮我确认".into(),
        ..topic_input(repo)
    };
    let t = call!(c, &bob, create_forum_topic, input);
    assert!(notified(&mut c, &alice, "discussion.created").await);
    assert_eq!(t.author, "bob");
    assert_eq!(t.repo, r.id);
    assert_eq!(
        c.delete_forum_category(req(&alice, cat.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let key = ForumKey {
        repo: repo.into(),
        id: t.id,
    };
    let mixed = ForumTopicPatch {
        body: Some("不可提交".into()),
        closed: Some(true),
        ..patch(&t)
    };
    assert_eq!(
        c.update_forum_topic(req(&bob, mixed))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    let invalid = NewForumReply {
        reply_to: t.id,
        ..response(repo, t.id)
    };
    assert_eq!(
        c.create_forum_reply(req(&alice, invalid))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert!(!notified(&mut c, &bob, "discussion.reply.created").await);
    let read = call!(
        c,
        &alice,
        mint_token,
        TokenSpec {
            repo: repo.into(),
            role: 5,
            scopes: vec!["issues:read".into()],
            ..Default::default()
        }
    )
    .token;
    let write = call!(
        c,
        &alice,
        mint_token,
        TokenSpec {
            repo: repo.into(),
            role: 5,
            scopes: vec!["issues:write".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(call!(c, &read, get_forum_topic, key.clone()), t);
    assert_eq!(
        c.get_forum_topic(req(&write, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.create_forum_reply(req(&read, response(repo, t.id)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let extra = call!(c, &bob, create_forum_topic, topic_input(repo));
    let restricted = call!(
        c,
        &write,
        update_forum_topic,
        ForumTopicPatch {
            closed: Some(true),
            ..patch(&extra)
        }
    );
    assert_eq!(restricted.version, 2);
    assert!(
        restricted.title.is_empty() && restricted.body.is_empty() && restricted.author.is_empty()
    );
    call!(
        c,
        &alice,
        delete_forum_topic,
        ForumTopicDelete {
            repo: repo.into(),
            id: extra.id,
            version: 2
        }
    );
    let first = call!(c, &write, create_forum_reply, response(repo, t.id));
    assert!(notified(&mut c, &bob, "discussion.reply.created").await);
    let mut proposed = ForumTopicPatch {
        answer: Some(first.id),
        ..patch(&t)
    };
    assert_eq!(
        c.update_forum_topic(req(&bob, proposed.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    proposed.version = 2;
    let answered = call!(c, &bob, update_forum_topic, proposed);
    assert!(notified(&mut c, &alice, "discussion.answered").await);
    let edit = ForumReplyPatch {
        repo: repo.into(),
        topic: t.id,
        id: first.id,
        body: "修订步骤".into(),
        version: 1,
    };
    let remove = ForumReplyDelete {
        repo: repo.into(),
        topic: t.id,
        id: first.id,
        version: 1,
    };
    assert_eq!(
        c.update_forum_reply(req(&alice, edit.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.delete_forum_reply(req(&alice, remove.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.delete_forum_topic(req(
            &bob,
            ForumTopicDelete {
                repo: repo.into(),
                id: t.id,
                version: answered.version
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::PermissionDenied
    );
    let cleared = call!(
        c,
        &bob,
        update_forum_topic,
        ForumTopicPatch {
            answer: Some(0),
            ..patch(&answered)
        }
    );
    assert_eq!(cleared.answer, 0);
    assert_eq!(
        c.update_forum_reply(req(&bob, edit.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let edited = call!(c, &alice, update_forum_reply, edit.clone());
    assert_eq!(edited.version, 2);
    assert_eq!(
        c.update_forum_reply(req(&alice, edit))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        c.delete_forum_reply(req(&alice, remove.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    let next = call!(
        c,
        &bob,
        create_forum_reply,
        NewForumReply {
            reply_to: first.id,
            ..response(repo, t.id)
        }
    );
    let remove = ForumReplyDelete {
        version: 2,
        ..remove
    };
    assert_eq!(
        c.delete_forum_reply(req(&alice, remove.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let page = ForumReplyQuery {
        repo: repo.into(),
        topic: t.id,
        limit: 1,
        after: 0,
    };
    assert_eq!(
        call!(c, &bob, list_forum_replies, page.clone()).replies,
        [edited]
    );
    assert_eq!(
        call!(
            c,
            &bob,
            list_forum_replies,
            ForumReplyQuery {
                after: first.id,
                ..page.clone()
            }
        )
        .replies,
        std::slice::from_ref(&next)
    );
    let other = call!(
        c,
        &alice,
        create_forum_topic,
        NewForumTopic {
            category: "".into(),
            ..topic_input(repo)
        }
    );
    assert_eq!(other.category, "general");
    let invalid = ForumTopicPatch {
        answer: Some(first.id),
        ..patch(&other)
    };
    assert_eq!(
        c.update_forum_topic(req(&bob, invalid.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.update_forum_topic(req(&alice, invalid))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let invalid_parent = NewForumReply {
        reply_to: first.id,
        ..response(repo, other.id)
    };
    assert_eq!(
        c.create_forum_reply(req(&bob, invalid_parent))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let query = ForumQuery {
        repo: repo.into(),
        query: "验证备份".into(),
        limit: 1,
        ..Default::default()
    };
    assert_eq!(
        call!(c, &bob, list_forum_topics, query.clone()).topics[0].id,
        t.id
    );
    assert_eq!(
        call!(
            c,
            &bob,
            list_forum_topics,
            ForumQuery {
                after: t.id,
                ..query
            }
        )
        .topics,
        [other]
    );
    call!(
        c,
        &bob,
        delete_forum_reply,
        ForumReplyDelete {
            repo: repo.into(),
            topic: t.id,
            id: next.id,
            version: next.version
        }
    );
    call!(c, &alice, delete_forum_reply, remove);
    let updated = call!(c, &bob, get_forum_topic, key.clone());
    let closed = call!(
        c,
        &bob,
        update_forum_topic,
        ForumTopicPatch {
            closed: Some(true),
            ..patch(&updated)
        }
    );
    assert_eq!(
        c.create_forum_reply(req(&alice, response(repo, t.id)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let opened = call!(
        c,
        &bob,
        update_forum_topic,
        ForumTopicPatch {
            closed: Some(false),
            ..patch(&closed)
        }
    );
    assert!(!opened.closed);
    let events = call!(
        c,
        &alice,
        list_events,
        EventQuery {
            repo: repo.into(),
            ..Default::default()
        }
    )
    .events;
    assert!(events.iter().any(|e| e.action == "discussion.unanswered"));
    assert!(
        events
            .iter()
            .filter(|e| e.action.starts_with("discussion."))
            .all(|e| e.number == 0)
    );
    call!(c, &alice, set_collaborator, Grant { role: 0, ..grant });
    assert_eq!(
        c.get_forum_topic(req(&bob, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_forum_replies(req(&bob, page))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert!(!notified(&mut c, &bob, "discussion.reply.created").await);
    call!(
        c,
        &alice,
        update_repository,
        RepoPatch {
            repo: repo.into(),
            version: r.version,
            archived: Some(true),
            ..Default::default()
        }
    );
    assert_eq!(call!(c, &alice, get_forum_topic, key), opened);
    assert_eq!(
        c.create_forum_reply(req(&alice, response(repo, t.id)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.update_forum_topic(req(
            &alice,
            ForumTopicPatch {
                closed: Some(true),
                ..patch(&opened)
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.create_forum_topic(req(&alice, topic_input(repo)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
}

#[tokio::test]
async fn og_discussion() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(&tmp.path().join("data")).await;
    let token = activate(&mut c).await;
    call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let run = |args: &[&str], success: bool| -> serde_json::Value {
        let out = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(tmp.path())
            .env_clear()
            .env("HOME", tmp.path())
            .env("OPENGIT_TOKEN", &token)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["--json", "-R", "alice/demo", "discussion"])
            .args(args)
            .output()
            .unwrap();
        assert_eq!(
            out.status.success(),
            success,
            "{args:?} {}",
            String::from_utf8_lossy(&out.stderr)
        );
        if !success {
            assert!(out.stdout.is_empty());
            return serde_json::Value::Null;
        }
        serde_json::from_slice(&out.stdout).unwrap()
    };
    let discussion = |args: &[&str]| run(args, true);
    discussion(&["category", "create", "帮助"]);
    assert_eq!(discussion(&["category", "list"])[1]["name"], "帮助");
    let topic = discussion(&["create", "-t", "提问", "-c", "帮助", "-b", "如何重试？"]);
    let id = topic["id"].to_string();
    let edit = ["edit", &id, "--version", "1", "-t", "安装失败"];
    assert_eq!(discussion(&edit)["title"], "安装失败");
    run(&edit, false);
    let reply = discussion(&["reply", &id, "-b", "重新安装"]);
    let rid = reply["id"].to_string();
    let edited = discussion(&["edit-reply", &id, &rid, "--version", "1", "-b", "重新下载"]);
    assert_eq!(discussion(&["replies", &id, "-L", "1"])[0], edited);
    assert_eq!(discussion(&["view", &id])["version"], 4);
    assert_eq!(
        discussion(&["answer", &id, &rid, "--version", "4"])["answer"],
        reply["id"]
    );
    assert_eq!(
        discussion(&["unanswer", &id, "--version", "5"])["answer"],
        0
    );
    let write = call!(
        c,
        &token,
        mint_token,
        TokenSpec {
            repo: topic["repo"].as_str().unwrap().into(),
            role: 5,
            scopes: vec!["issues:write".into()],
            ..Default::default()
        }
    )
    .token;
    let restricted = |args: &[&str]| {
        let out = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(tmp.path())
            .env_clear()
            .env("HOME", tmp.path())
            .env("OPENGIT_TOKEN", &write)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["-R", "alice/demo", "discussion"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    let receipt = restricted(&["close", &id, "--version", "6"]);
    assert!(receipt.contains("版本 7"));
    assert!(!receipt.contains("开放") && !receipt.contains("未采纳答案"));
    assert!(discussion(&["list"]).as_array().unwrap().is_empty());
    let result = discussion(&["list", "--state", "closed", "-S", "下载", "-c", "帮助"]);
    assert_eq!(result[0]["id"], topic["id"]);
    let reopened = restricted(&["reopen", &id, "--version", "7", "--json"]);
    let summary: serde_json::Value = serde_json::from_str(&reopened).unwrap();
    assert_eq!(
        summary,
        serde_json::json!({"repo":topic["repo"], "id":topic["id"], "version":8})
    );
    assert_eq!(discussion(&["view", &id])["closed"], false);
    discussion(&["delete-reply", &id, &rid, "--version", "2", "--yes"]);
    assert!(discussion(&["replies", &id]).as_array().unwrap().is_empty());
    run(&["delete", &id, "--version", "9"], false);
    discussion(&["reply", &id, "-b", "新的回复"]);
    run(&["delete", &id, "--version", "9", "--yes"], false);
    discussion(&["delete", &id, "--version", "10", "--yes"]);
    run(&["view", &id], false);
    run(&["replies", &id], false);
    discussion(&["category", "delete", "帮助", "--yes"]);
    assert_eq!(
        discussion(&["category", "list"]).as_array().unwrap().len(),
        1
    );
}
