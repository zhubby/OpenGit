// [INPUT]: 真实服务和 og 进程、私有仓库中的 Issue 评论、多个 MR 版本与行内回复
// [OUTPUT]: 评论数量及字节分页、最新快照、版本历史续读、令牌作用域与逐页撤权断言
// [POS]: 在隔离目录和回环服务中对比 gRPC、终端与 JSON 结果
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[tokio::test]
async fn delete_comment_permissions() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "comment-delete".into(),
            ..Default::default()
        }
    )
    .id;
    call!(
        c,
        &alice,
        set_collaborator,
        Grant {
            repo: repo.clone(),
            login: "bob".into(),
            role: 1,
            ..Default::default()
        }
    );
    let issue = call!(
        c,
        &alice,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "Comment deletion".into(),
            ..Default::default()
        }
    );
    let alice_comment = call!(
        c,
        &alice,
        comment,
        Discussion {
            repo: repo.clone(),
            number: issue.number,
            body: "owner comment".into(),
            ..Default::default()
        }
    );
    let bob_comment = call!(
        c,
        &bob,
        comment,
        Discussion {
            repo: repo.clone(),
            number: issue.number,
            body: "author comment".into(),
            ..Default::default()
        }
    );
    let reply = call!(
        c,
        &bob,
        comment,
        Discussion {
            repo: repo.clone(),
            number: issue.number,
            reply_to: alice_comment.id,
            body: "reply".into(),
            ..Default::default()
        }
    );

    assert_eq!(
        c.delete_comment(req(
            &bob,
            Discussion {
                repo: repo.clone(),
                number: issue.number,
                id: alice_comment.id,
                ..Default::default()
            },
        ))
        .await
        .unwrap_err()
        .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.delete_comment(req(
            &alice,
            Discussion {
                repo: repo.clone(),
                number: issue.number,
                id: alice_comment.id,
                ..Default::default()
            },
        ))
        .await
        .unwrap_err()
        .code(),
        Code::FailedPrecondition
    );
    call!(
        c,
        &bob,
        delete_comment,
        Discussion {
            repo: repo.clone(),
            id: bob_comment.id,
            ..Default::default()
        }
    );
    call!(
        c,
        &bob,
        delete_comment,
        Discussion {
            repo: repo.clone(),
            id: reply.id,
            ..Default::default()
        }
    );
    call!(
        c,
        &alice,
        set_collaborator,
        Grant {
            repo: repo.clone(),
            login: "bob".into(),
            role: 4,
            ..Default::default()
        }
    );
    call!(
        c,
        &bob,
        delete_comment,
        Discussion {
            repo: repo.clone(),
            number: issue.number,
            id: alice_comment.id,
            ..Default::default()
        }
    );
    assert!(
        call!(
            c,
            &alice,
            list_comments,
            ItemKey {
                repo,
                number: issue.number,
            }
        )
        .comments
        .is_empty()
    );
}

#[tokio::test]
async fn discussion_resolution_and_review_withdrawal() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "p0-review".into(),
            ..Default::default()
        }
    )
    .id;
    call!(
        c,
        &alice,
        set_collaborator,
        Grant {
            repo: repo.clone(),
            login: "bob".into(),
            role: 3,
            ..Default::default()
        }
    );
    let base = call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "main".into(),
            path: "base".into(),
            message: "base".into(),
            content: b"base".to_vec(),
            ..Default::default()
        }
    )
    .oid;
    call!(
        c,
        &alice,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/work".into(),
            target: base.clone(),
            ..Default::default()
        }
    );
    let head = call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "work".into(),
            path: "change".into(),
            message: "change".into(),
            content: b"change".to_vec(),
            expected: base,
            ..Default::default()
        }
    )
    .oid;
    let mr = call!(
        c,
        &bob,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            title: "review".into(),
            head: "work".into(),
            base: "main".into(),
            ..Default::default()
        }
    );
    let comment = call!(
        c,
        &bob,
        comment,
        Discussion {
            repo: repo.clone(),
            number: mr.number,
            body: "resolve me".into(),
            path: "change".into(),
            line: 1,
            oid: head.clone(),
            ..Default::default()
        }
    );
    let resolved = call!(
        c,
        &alice,
        resolve_discussion,
        Discussion {
            repo: repo.clone(),
            number: mr.number,
            id: comment.id,
            resolve: Some(true),
            ..Default::default()
        }
    );
    assert!(resolved.resolved);
    let reopened = call!(
        c,
        &alice,
        resolve_discussion,
        Discussion {
            repo: repo.clone(),
            number: mr.number,
            id: comment.id,
            resolve: Some(false),
            ..Default::default()
        }
    );
    assert!(!reopened.resolved);
    let approved = call!(
        c,
        &alice,
        review,
        Decision {
            repo: repo.clone(),
            number: mr.number,
            head,
            verdict: "approve".into(),
            ..Default::default()
        }
    );
    call!(
        c,
        &alice,
        unapprove,
        Decision {
            repo: repo.clone(),
            number: mr.number,
            head: approved.head,
            ..Default::default()
        }
    );
    let reviews = call!(
        c,
        &alice,
        list_reviews,
        ItemKey {
            repo,
            number: mr.number
        }
    );
    assert!(reviews.reviews[0].withdrawn);
}

#[tokio::test]
async fn paged_discussions() {
    use prost::Message;
    const BUDGET: usize = 3 * 1024 * 1024;
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "discussions".into(),
            ..Default::default()
        }
    )
    .id;
    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant(1));
    let issue = call!(
        c,
        &alice,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "Paged Issue discussion".into(),
            ..Default::default()
        }
    );
    let query = |number, after, limit| DiscussionQuery {
        repo: repo.clone(),
        number,
        after,
        limit,
        latest: false,
    };
    let mut expected = Vec::new();
    for index in 1..=201 {
        expected.push(call!(
            c,
            &alice,
            comment,
            Discussion {
                repo: repo.clone(),
                number: issue.number,
                body: format!("Issue comment {index}"),
                ..Default::default()
            }
        ));
    }
    let read = call!(
        c,
        &bob,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 1,
            scopes: vec!["issues:read".into()],
            ..Default::default()
        }
    )
    .token;
    let first = call!(c, &read, list_comment_page, query(issue.number, 0, 0));
    assert_eq!(first.comments, expected[..50]);
    assert_eq!(first.next, expected[49].id);
    assert!(first.more && first.encoded_len() <= BUDGET);
    let rest = call!(
        c,
        &read,
        list_comment_page,
        query(issue.number, first.next, 200)
    );
    assert_eq!(rest.comments, expected[50..]);
    assert_eq!(rest.next, expected[200].id);
    assert!(!rest.more);
    let maximum = call!(c, &read, list_comment_page, query(issue.number, 0, 200));
    assert_eq!(maximum.comments, expected[..200]);
    assert!(maximum.more);
    let tail = call!(
        c,
        &read,
        list_comment_page,
        DiscussionQuery {
            latest: true,
            ..query(issue.number, 0, 0)
        }
    );
    assert_eq!(tail.comments, expected[151..]);
    assert_eq!(tail.next, rest.next);
    assert!(!tail.more);
    let empty = call!(
        c,
        &read,
        list_comment_page,
        query(issue.number, rest.next, 50)
    );
    assert!(empty.comments.is_empty() && !empty.more);
    assert_eq!(empty.next, rest.next);
    assert_eq!(
        call!(
            c,
            &read,
            list_comments,
            ItemKey {
                repo: repo.clone(),
                number: issue.number,
            }
        )
        .comments,
        expected
    );
    for invalid in [
        query(issue.number, -1, 50),
        query(issue.number, 0, -1),
        query(issue.number, 0, 201),
        DiscussionQuery {
            latest: true,
            ..query(issue.number, first.next, 50)
        },
    ] {
        assert_eq!(
            c.list_comment_page(req(&read, invalid))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    let base = call!(
        c,
        &alice,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "main".into(),
            path: "file".into(),
            message: "Initial content".into(),
            content: b"initial\n".to_vec(),
            ..Default::default()
        }
    )
    .oid;
    call!(
        c,
        &alice,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/topic".into(),
            target: base.clone(),
            ..Default::default()
        }
    );
    let change = |expected: &str, content: &[u8]| FileChange {
        repo: repo.clone(),
        branch: "topic".into(),
        path: "file".into(),
        message: "Update content".into(),
        content: content.into(),
        expected: expected.into(),
        ..Default::default()
    };
    let head = call!(c, &alice, commit_file, change(&base, b"changed\n")).oid;
    let mr = call!(
        c,
        &alice,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            title: "Large MR discussion".into(),
            head: "topic".into(),
            base: "main".into(),
            ..Default::default()
        }
    );
    let mut large = Vec::new();
    for index in 1..=70 {
        large.push(call!(
            c,
            &alice,
            comment,
            Discussion {
                repo: repo.clone(),
                number: mr.number,
                body: format!("{index} {}", "x".repeat(60_000)),
                path: "file".into(),
                line: 1,
                oid: head.clone(),
                ..Default::default()
            }
        ));
    }
    let first_large = call!(c, &read, list_comment_page, query(mr.number, 0, 200));
    assert!(first_large.comments.len() > 1 && first_large.comments.len() < 70);
    assert!(first_large.more && first_large.encoded_len() <= BUDGET);
    let last_large = call!(
        c,
        &read,
        list_comment_page,
        query(mr.number, first_large.next, 200)
    );
    assert!(!last_large.more && last_large.encoded_len() <= BUDGET);
    assert_eq!(
        [
            first_large.comments.as_slice(),
            last_large.comments.as_slice()
        ]
        .concat(),
        large
    );
    let latest = call!(
        c,
        &read,
        list_comment_page,
        DiscussionQuery {
            latest: true,
            ..query(mr.number, 0, 200)
        }
    );
    assert!(!latest.more && latest.encoded_len() <= BUDGET);
    assert!(latest.comments.len() > 1 && latest.comments.len() < 70);
    assert_eq!(latest.comments, large[70 - latest.comments.len()..]);
    assert_eq!(latest.next, large.last().unwrap().id);
    call!(c, &alice, commit_file, change(&head, b"advanced\n"));
    let outdated = call!(c, &read, list_comment_page, query(mr.number, 0, 1));
    assert_eq!(outdated.comments[0].id, large[0].id);
    assert!(outdated.comments[0].outdated);
    call!(c, &alice, set_collaborator, grant(0));
    for revoked in [
        query(issue.number, first.next, 50),
        query(mr.number, first_large.next, 50),
        DiscussionQuery {
            latest: true,
            ..query(mr.number, 0, 50)
        },
    ] {
        assert_eq!(
            c.list_comment_page(req(&read, revoked))
                .await
                .unwrap_err()
                .code(),
            Code::NotFound
        );
    }
}

#[tokio::test]
async fn versioned_review_history() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    )
    .id;
    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant(3));
    let change = |branch: &str, path: &str, expected: &str| FileChange {
        repo: repo.clone(),
        branch: branch.into(),
        path: path.into(),
        message: path.into(),
        content: b"example\n".to_vec(),
        expected: expected.into(),
        ..Default::default()
    };
    let base = call!(c, &alice, commit_file, change("main", "init", "")).oid;
    call!(
        c,
        &alice,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/work".into(),
            target: base.clone(),
            ..Default::default()
        }
    );
    let head = call!(c, &alice, commit_file, change("work", "feature", &base)).oid;
    let mr = call!(
        c,
        &alice,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            head: "work".into(),
            base: "main".into(),
            title: "test".into(),
            ..Default::default()
        }
    );
    let query = |before| ReviewHistoryQuery {
        repo: repo.clone(),
        number: mr.number,
        before,
        limit: 2,
        cursor: None,
    };
    let review = |oid: &str, verdict: &str| Decision {
        repo: repo.clone(),
        number: mr.number,
        head: oid.into(),
        verdict: verdict.into(),
        body: format!("review {verdict}"),
        ..Default::default()
    };
    let comment = |body: &str, reply_to| Discussion {
        repo: repo.clone(),
        number: mr.number,
        body: body.into(),
        reply_to,
        ..Default::default()
    };
    let first = call!(
        c,
        &bob,
        review,
        Decision {
            body: "review changes\0before update".into(),
            ..review(&head, "changes")
        }
    );
    let inline = call!(
        c,
        &bob,
        comment,
        Discussion {
            path: "feature".into(),
            line: 1,
            oid: head.clone(),
            ..comment("fix this", 0)
        }
    );
    let reply = call!(c, &alice, comment, comment("fixed", inline.id));
    let nested = call!(c, &bob, comment, comment("thanks\0details", reply.id));
    call!(
        c,
        &bob,
        comment,
        Discussion {
            id: inline.id,
            resolve: Some(true),
            ..comment("", 0)
        }
    );
    let other = call!(c, &alice, comment, comment("general\0discussion", 0));
    call!(c, &bob, comment, comment("general reply", other.id));
    let initial = call!(c, &alice, list_review_history, query(0));
    assert!(!initial.versions[0].comments[0].outdated);

    // 仅更新目标分支时，新旧快照共享源提交的评审。更换源提交后独立归组。
    let updated = call!(c, &alice, commit_file, change("main", "independent", &base)).oid;
    let new = call!(c, &alice, commit_file, change("work", "fixed", &head)).oid;
    let second = call!(c, &bob, review, review(&new, "approve"));
    let scoped = |permission: &str| TokenSpec {
        repo: repo.clone(),
        role: 1,
        scopes: vec![permission.into()],
        ..Default::default()
    };
    let read = call!(c, &bob, mint_token, scoped("issues:read")).token;
    let write = call!(c, &bob, mint_token, scoped("reviews:write")).token;
    let page = call!(c, &read, list_review_history, query(0));
    assert_eq!(page.next, 2);
    assert_eq!(page.versions.len(), 2);
    let recent = &page.versions[0];
    assert_eq!(recent.snapshot.as_ref().unwrap().version, 3);
    assert_eq!(recent.reviews, [second]);
    assert!(recent.comments.is_empty());
    let old = &page.versions[1];
    assert_eq!(old.snapshot.as_ref().unwrap().base, updated);
    assert_eq!(old.reviews, [first]);
    assert_eq!(old.comments.len(), 3);
    assert!(old.comments[0].resolved && old.comments[0].outdated);
    assert_eq!(old.comments[1], reply);
    assert_eq!(old.comments[2], nested);
    let last = call!(c, &read, list_review_history, query(page.next));
    assert_eq!(last.next, 0);
    assert_eq!(last.versions.len(), 1);
    assert_eq!(last.versions[0].snapshot.as_ref().unwrap().base, base);
    assert_eq!(last.versions[0].comments, old.comments);
    assert_eq!(last.versions[0].reviews, old.reviews);
    assert_eq!(
        call!(c, &read, list_review_history, query(1)),
        ReviewHistory::default()
    );

    let cli = |args: &[&str]| {
        let out = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(root)
            .env_clear()
            .env("HOME", root)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .env("OPENGIT_TOKEN", &read)
            .args(["mr", "history", "1", "-R", "alice/demo", "-L", "2"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        out
    };
    let text = cli(&[]);
    let lines = String::from_utf8(text.stdout).unwrap();
    for needle in [
        "版本 3",
        "版本 2",
        "feature:1",
        "@bob",
        "已解决",
        "已过期",
        "回复",
        "thanks",
        "review changes",
    ] {
        assert!(lines.contains(needle), "{lines}");
    }
    assert!(!lines.contains("general"));
    assert!(
        String::from_utf8(text.stderr)
            .unwrap()
            .contains("--before 2")
    );
    let json = cli(&["--before", "2", "--json"]);
    assert_eq!(
        serde_json::from_slice::<ReviewHistory>(&json.stdout).unwrap(),
        last
    );
    let issue = call!(
        c,
        &alice,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "issue".into(),
            ..Default::default()
        }
    );
    for (token, input, code) in [
        (&read, query(-1), Code::InvalidArgument),
        (
            &read,
            ReviewHistoryQuery {
                number: issue.number,
                ..query(0)
            },
            Code::InvalidArgument,
        ),
        (&write, query(0), Code::PermissionDenied),
    ] {
        assert_eq!(
            c.list_review_history(req(token, input))
                .await
                .unwrap_err()
                .code(),
            code
        );
    }
    // 大评审只占一个版本时可读，多个相同源提交的快照不能放大同页响应。
    let big = Decision {
        body: "x".repeat(2 * 1024 * 1024),
        ..review(&new, "comment")
    };
    call!(c, &bob, review, big.clone());
    let latest = call!(c, &alice, commit_file, change("main", "another", &updated)).oid;
    let bounded = call!(c, &read, list_review_history, query(0));
    assert_eq!(bounded.versions.len(), 1);
    assert_eq!(bounded.next, 4);
    let following = call!(c, &read, list_review_history, query(bounded.next));
    assert_eq!(following.versions.len(), 2);
    assert_eq!(following.versions[0].reviews, bounded.versions[0].reviews);
    assert_eq!(following.next, 2);
    let second_big = call!(
        c,
        &bob,
        review,
        Decision {
            body: "y".repeat(2 * 1024 * 1024),
            ..big
        }
    );
    // 未声明支持分段的客户端仍收到原错误，不会误认部分评审为完整版本。
    assert_eq!(
        c.list_review_history(req(&read, query(0)))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    let continued = |cursor: &str| ReviewHistoryQuery {
        cursor: Some(cursor.into()),
        ..query(0)
    };
    let part = call!(c, &read, list_review_history, continued(""));
    assert_eq!(part.next, 0);
    assert_eq!(part.versions, bounded.versions);
    let cursor = part.next_cursor.unwrap();
    let output = cli(&[]);
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .contains(&format!("--cursor {cursor}"))
    );
    // 新增快照后仍应续读第 4 版，第二段只包含尚未返回的决定。
    call!(c, &alice, commit_file, change("main", "newer", &latest));
    let rest = call!(c, &read, list_review_history, continued(&cursor));
    assert_eq!(rest.versions.len(), 1);
    assert_eq!(rest.versions[0].snapshot, part.versions[0].snapshot);
    assert_eq!(rest.versions[0].reviews, [second_big]);
    assert_eq!(rest.next_cursor, None);
    assert_eq!(rest.next, 4);
    let json = cli(&["--cursor", &cursor, "--json"]);
    assert_eq!(
        serde_json::from_slice::<ReviewHistory>(&json.stdout).unwrap(),
        rest
    );
    for bad in [
        continued("invalid"),
        continued(&format!("other.{cursor}")),
        ReviewHistoryQuery {
            before: 2,
            ..continued(&cursor)
        },
    ] {
        assert_eq!(
            c.list_review_history(req(&read, bad))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    // 跨段、跨查询批次的回复仍能沿父链归组。普通评论与其他提交的讨论不能混入。
    let root = call!(
        c,
        &bob,
        comment,
        Discussion {
            path: "fixed".into(),
            line: 1,
            oid: new.clone(),
            ..comment("new thread", 0)
        }
    );
    let mut expected = vec![root.clone()];
    for _ in 0..16 {
        expected.push(call!(
            c,
            &alice,
            comment,
            comment(&"b".repeat(65536), root.id)
        ));
    }
    let parent = expected[1].id;
    for _ in 0..48 {
        call!(c, &alice, comment, comment("ordinary reply", other.id));
    }
    expected.push(call!(
        c,
        &bob,
        comment,
        comment("nested across pages", parent)
    ));
    let middle = call!(c, &read, list_review_history, continued(&cursor));
    let last_cursor = middle.next_cursor.as_deref().unwrap();
    assert_eq!(middle.next, 0);
    assert_eq!(middle.versions[0].reviews, rest.versions[0].reviews);
    assert!(middle.versions[0].comments.len() > 1);
    let end = call!(c, &read, list_review_history, continued(last_cursor));
    assert_eq!(end.next_cursor, None);
    assert_eq!(end.next, 4);
    assert_eq!(end.versions[0].snapshot, rest.versions[0].snapshot);
    assert!(end.versions[0].reviews.is_empty());
    assert_eq!(
        [
            middle.versions[0].comments.as_slice(),
            end.versions[0].comments.as_slice()
        ]
        .concat(),
        expected
    );
    // 单条记录大于 3 MiB 时独占一页。后一条回复通过相同快照继续读取。
    let newest = call!(c, &alice, commit_file, change("work", "huge", &new)).oid;
    let long_path = call!(
        c,
        &bob,
        comment,
        Discussion {
            path: "a".repeat(3 * 1024 * 1024),
            line: 1,
            oid: newest.clone(),
            ..comment("large path", 0)
        }
    );
    let after_path = call!(
        c,
        &alice,
        comment,
        comment("after large path", long_path.id)
    );
    let huge = call!(c, &read, list_review_history, continued(""));
    assert_eq!(huge.versions.len(), 1);
    assert_eq!(huge.versions[0].comments, [long_path]);
    let tail = call!(
        c,
        &read,
        list_review_history,
        continued(huge.next_cursor.as_deref().unwrap())
    );
    assert_eq!(tail.next_cursor, None);
    assert_eq!(tail.next, 6);
    assert_eq!(tail.versions[0].comments, [after_path]);
    call!(c, &alice, set_collaborator, grant(0));
    assert_eq!(
        c.list_review_history(req(&read, continued(last_cursor)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_review_history(req(&read, query(page.next)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
}
