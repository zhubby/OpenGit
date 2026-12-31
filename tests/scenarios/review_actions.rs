// [INPUT]: 临时 OpenGit、真实合并请求、旧版评审数据和带幂等键的写请求
// [OUTPUT]: 评论权限、解决与撤回、CLI 撤回标记、合并门槛、升级到格式 36 的兼容性和操作回执的端到端断言
// [POS]: reviews 的写入场景，在回环服务和独立数据卷执行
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

async fn protected_mr(c: &mut Client) -> (String, String, Decision) {
    let alice = activate(c).await;
    let bob = invite(c, &alice).await;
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
    call!(
        c,
        &alice,
        set_rules,
        Rules {
            repo: repo.clone(),
            approvals: 1,
            ..Default::default()
        }
    );
    (
        alice,
        bob,
        Decision {
            repo,
            number: mr.number,
            head,
            verdict: "approve".into(),
            ..Default::default()
        },
    )
}

fn item(review: &Decision) -> ItemKey {
    ItemKey {
        repo: review.repo.clone(),
        number: review.number,
    }
}

#[tokio::test]
async fn discussion_resolution_and_review_withdrawal() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(tmp.path()).await;
    let (alice, bob, review) = protected_mr(&mut c).await;
    let comment = call!(
        c,
        &bob,
        comment,
        Discussion {
            repo: review.repo.clone(),
            number: review.number,
            body: "resolve me".into(),
            path: "change".into(),
            line: 1,
            oid: review.head.clone(),
            ..Default::default()
        }
    );
    let resolved = call!(
        c,
        &alice,
        resolve_discussion,
        Discussion {
            repo: review.repo.clone(),
            number: review.number,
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
            repo: review.repo.clone(),
            number: review.number,
            id: comment.id,
            resolve: Some(false),
            ..Default::default()
        }
    );
    assert!(!reopened.resolved);
    let approved = call!(c, &alice, review, review.clone());
    call!(c, &alice, unapprove, approved);
    let reviews = call!(c, &alice, list_reviews, item(&review));
    assert!(reviews.reviews[0].withdrawn);
    for command in ["reviews", "history"] {
        let output = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(tmp.path())
            .env_clear()
            .env("HOME", tmp.path())
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .env("OPENGIT_TOKEN", &alice)
            .args([
                "mr",
                command,
                &review.number.to_string(),
                "-R",
                "alice/p0-review",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8_lossy(&output.stdout).contains("approve（已撤回）"));
    }
}

#[tokio::test]
async fn withdrawal_blocks_merge_until_new_approval() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let (alice, _, approval) = protected_mr(&mut c).await;
    let key = item(&approval);
    let status = call!(c, &alice, merge_status, key.clone());
    assert_eq!(status.reasons, ["approval required"]);
    let merge = MergeSpec {
        repo: key.repo.clone(),
        number: key.number,
        head: status.head,
        base: status.base,
        ..Default::default()
    };
    for verdict in ["approve", "approve", "comment"] {
        call!(
            c,
            &alice,
            review,
            Decision {
                verdict: verdict.into(),
                ..approval.clone()
            }
        );
    }
    assert_eq!(call!(c, &alice, merge_status, key.clone()).approvals, 1);
    call!(c, &alice, unapprove, approval.clone());
    let blocked = call!(c, &alice, merge_status, key.clone());
    assert_eq!(blocked.approvals, 0);
    assert_eq!(blocked.reasons, ["approval required"]);
    let err = c.merge(req(&alice, merge.clone())).await.unwrap_err();
    assert_eq!(err.code(), Code::FailedPrecondition);
    assert_eq!(err.message(), "approval required");
    call!(c, &alice, unapprove, approval.clone());
    let rows = call!(c, &alice, list_reviews, key.clone()).reviews;
    assert!(!rows[0].withdrawn && rows[1].withdrawn && !rows[2].withdrawn);

    call!(
        c,
        &alice,
        review,
        Decision {
            verdict: "changes".into(),
            ..approval.clone()
        }
    );
    call!(c, &alice, unapprove, approval.clone());
    assert_eq!(
        call!(c, &alice, list_reviews, key.clone()).reviews[..3],
        rows
    );
    assert!(
        call!(c, &alice, merge_status, key.clone())
            .reasons
            .iter()
            .any(|reason| reason == "changes requested")
    );
    call!(c, &alice, review, approval.clone());
    call!(c, &alice, unapprove, approval.clone());
    assert_eq!(call!(c, &alice, merge_status, key.clone()), blocked);
    let submitted = call!(
        c,
        &alice,
        review,
        Decision {
            withdrawn: true,
            ..approval
        }
    );
    assert!(!submitted.withdrawn);
    assert_eq!(call!(c, &alice, merge, merge).state, "merged");
}

#[tokio::test]
async fn upgrade_v28_preserves_approval_and_review_history() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(tmp.path()).await;
    let (alice, _, approval) = protected_mr(&mut c).await;
    let approved = call!(c, &alice, review, approval.clone());
    drop(c);
    drop(server);
    let remove = if tmp.path().join("postgres.id").exists() {
        "UPDATE reviews SET body=(body::jsonb - 'withdrawn')::text;"
    } else {
        "UPDATE reviews SET body=json_remove(body,'$.withdrawn');"
    };
    prepare_legacy_volume(
        tmp.path(),
        28,
        &format!(
            "{remove} DROP TABLE account_emails; DROP TABLE registration_settings; DROP TABLE two_factor_methods; DROP TABLE two_factor_recovery_codes; DROP TABLE two_factor_challenges; DROP TABLE account_email_deliveries; DROP TABLE account_email_actions; DROP INDEX site_token_expiry; DROP TABLE site_user_tokens; DROP TABLE site_project_members; DROP TABLE site_projects; DROP TABLE site_accounts; DROP TABLE site_user_mappings; DROP TABLE site_integrations; DROP TABLE issue_attachments; DELETE FROM schema_migrations WHERE version>=29;"
        ),
    )
    .await;
    let (_server, mut c) = start(tmp.path()).await;
    let key = item(&approval);
    assert_eq!(
        call!(c, &alice, list_reviews, key.clone()).reviews,
        std::slice::from_ref(&approved)
    );
    let history = call!(
        c,
        &alice,
        list_review_history,
        ReviewHistoryQuery {
            repo: key.repo.clone(),
            number: key.number,
            ..Default::default()
        }
    );
    assert_eq!(history.versions[0].reviews, [approved]);
    assert_eq!(call!(c, &alice, merge_status, key.clone()).approvals, 1);
    call!(c, &alice, unapprove, approval);
    assert_eq!(call!(c, &alice, merge_status, key).approvals, 0);
}

#[tokio::test]
async fn typed_operation_receipts() {
    use prost::Message;
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let (alice, _, approval) = protected_mr(&mut c).await;
    let repo = approval.repo.clone();
    macro_rules! check {
        ($method:ident, $request:expr, $reply:ident) => {{
            let mut request = req(&alice, $request);
            request
                .metadata_mut()
                .insert("idempotency-key", "typed".parse().unwrap());
            let response = c.$method(request).await.unwrap().into_inner();
            let receipt = call!(
                c,
                &alice,
                get_operation_receipt,
                OperationReceiptQuery {
                    method: stringify!($method).into(),
                    key: "typed".into()
                }
            );
            assert_eq!(receipt.state, "committed");
            assert_eq!(
                receipt.result_type,
                concat!("opengit.v1.", stringify!($reply)),
                "{}",
                stringify!($method)
            );
            assert_eq!($reply::decode(receipt.result.as_slice()).unwrap(), response);
            response
        }};
    }
    check!(review, approval.clone(), Decision);
    check!(unapprove, approval, Empty);
    let issue = check!(
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "receipt".into(),
            ..Default::default()
        },
        Item
    );
    check!(
        set_assignees,
        Assignment {
            repo: repo.clone(),
            number: issue.number,
            version: issue.version,
            assignees: vec!["alice".into()]
        },
        Item
    );
    check!(
        put_label,
        Label {
            repo: repo.clone(),
            name: "bug".into(),
            ..Default::default()
        },
        Label
    );
    check!(
        put_milestone,
        Milestone {
            repo: repo.clone(),
            name: "first".into(),
            ..Default::default()
        },
        Milestone
    );
    let comment = check!(
        comment,
        Discussion {
            repo: repo.clone(),
            number: issue.number,
            body: "status".into(),
            ..Default::default()
        },
        Discussion
    );
    check!(
        resolve_discussion,
        Discussion {
            repo,
            number: issue.number,
            id: comment.id,
            resolve: Some(true),
            ..Default::default()
        },
        Discussion
    );
}
