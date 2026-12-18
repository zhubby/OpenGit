// [INPUT]: 真实服务进程、真实 og、私有仓库、等待审批和可直接合并的 MR
// [OUTPUT]: 跨仓队列翻页、公平轮询、退避重试、原凭据撤销和分页授权回归
// [POS]: SQLite 与 PostgreSQL 共用测试，不改动用户目录
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use tokio::time::{Duration, sleep, timeout};

async fn enqueue(c: &mut Client, a: &str, name: &str, count: i64, method: &str) -> ItemKey {
    let repo = upkeep::create(c, a, name).await;
    let base = call!(
        c,
        a,
        read_code,
        CodeQuery {
            repo: repo.clone(),
            action: "tree".into(),
            revision: "main".into(),
            ..Default::default()
        }
    )
    .oid;
    call!(
        c,
        a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/topic".into(),
            target: base.clone(),
            ..Default::default()
        }
    );
    let change = |branch: &str| FileChange {
        repo: repo.clone(),
        branch: branch.into(),
        path: branch.into(),
        message: "edit".into(),
        expected: base.clone(),
        content: b"test".to_vec(),
        ..Default::default()
    };
    let head = call!(c, a, commit_file, change("topic")).oid;
    let base = if method == "ff" {
        call!(c, a, commit_file, change("main")).oid
    } else {
        base
    };
    if count > 1 {
        call!(
            c,
            a,
            set_ref_rule,
            RefRule {
                repo: repo.clone(),
                pattern: "refs/heads/main".into(),
                require_mr: true,
                approvals: 1,
                ..Default::default()
            }
        );
    }
    for number in 1..=count {
        let item = call!(
            c,
            a,
            create_merge_request,
            NewItem {
                repo: repo.clone(),
                head: "topic".into(),
                base: "main".into(),
                title: format!("change {number}"),
                ..Default::default()
            }
        );
        assert_eq!(item.number, number);
        call!(
            c,
            a,
            merge_with,
            MergePlan {
                method: method.into(),
                enqueue: true,
                spec: Some(MergeSpec {
                    repo: repo.clone(),
                    number,
                    head: head.clone(),
                    base: base.clone(),
                    squash: false
                })
            }
        );
    }
    ItemKey { repo, number: 1 }
}

async fn check_progress(count: i64, method: &str) {
    let temp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(temp.path()).await;
    let a = activate(&mut c).await;
    let waiting = enqueue(&mut c, &a, "blocked", count, method).await;
    // created 精度为秒。保证第二个仓库严格排在所有待处理项之后。
    sleep(Duration::from_millis(1050)).await;
    let ready = enqueue(&mut c, &a, "ready", 1, "merge").await;
    timeout(Duration::from_secs(13), async {
        while call!(c, &a, get_item, ready.clone()).state != "merged" {
            sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .expect("other repository must progress without manual cancellation");
    assert_eq!(call!(c, &a, get_item, waiting.clone()).state, "open");
    call!(c, &a, cancel_merge, waiting);
}

#[tokio::test]
async fn pending_page_does_not_starve_other_repos() {
    check_progress(64, "merge").await;
}

#[tokio::test]
async fn impossible_ff_does_not_block_other_repos() {
    check_progress(1, "ff").await;
}

fn page(repo: &str, after: &str) -> MergeQueueQuery {
    MergeQueueQuery {
        repo: repo.into(),
        after: after.into(),
        limit: 1,
    }
}

#[tokio::test]
async fn queue_pagination_and_scopes() {
    let temp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(temp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let key = enqueue(&mut c, &a, "blocked", 2, "merge").await;
    let first = page(&key.repo, "");
    assert_eq!(
        c.list_merge_queue(req(&b, first.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let scope = |role, permission: &str| TokenSpec {
        repo: key.repo.clone(),
        role,
        scopes: vec![permission.into()],
        ..Default::default()
    };
    let read = call!(c, &a, mint_token, scope(4, "issues:read")).token;
    let write = call!(c, &a, mint_token, scope(3, "reviews:write")).token;
    let one = call!(c, &read, list_merge_queue, first.clone());
    assert_eq!(one.entries.len(), 1);
    assert_eq!(one.entries[0].number, 1);
    assert_eq!(one.entries[0].state, "queued");
    assert_eq!(one.entries[0].failures, 0);
    assert!(!one.next.is_empty());
    let two = call!(c, &read, list_merge_queue, page(&key.repo, &one.next));
    assert_eq!(two.entries.len(), 1);
    assert_eq!(two.entries[0].number, 2);
    assert!(two.next.is_empty());
    for (token, request, code) in [
        (&write, first.clone(), Code::PermissionDenied),
        (&read, page(&key.repo, "bad"), Code::InvalidArgument),
        (
            &read,
            MergeQueueQuery {
                limit: 201,
                ..first
            },
            Code::InvalidArgument,
        ),
    ] {
        assert_eq!(
            c.list_merge_queue(req(token, request))
                .await
                .unwrap_err()
                .code(),
            code
        );
    }
    for (token, code) in [
        (&read, Code::PermissionDenied),
        (&write, Code::PermissionDenied),
        (&a, Code::FailedPrecondition),
    ] {
        assert_eq!(
            c.retry_merge(req(token, key.clone()))
                .await
                .unwrap_err()
                .code(),
            code
        );
    }
    call!(c, &a, cancel_merge, key.clone());
    assert_eq!(
        c.retry_merge(req(&a, key)).await.unwrap_err().code(),
        Code::NotFound
    );
}

async fn wait_failure(c: &mut Client, token: &str, repo: &str, failures: i64) -> MergeQueueEntry {
    timeout(Duration::from_secs(12), async {
        loop {
            let entry = call!(c, token, list_merge_queue, page(repo, ""))
                .entries
                .remove(0);
            if entry.failures >= failures {
                assert_eq!(entry.failures, failures);
                assert_eq!(entry.state, "backoff");
                assert_eq!(entry.reason, "linear_merge_impossible");
                return entry;
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("failed merge visible")
}

#[tokio::test]
async fn queue_backoff_retry_and_revocation() {
    let temp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(temp.path()).await;
    let a = activate(&mut c).await;
    let key = enqueue(&mut c, &a, "blocked", 1, "ff").await;
    let entry = wait_failure(&mut c, &a, &key.repo, 1).await;
    assert_eq!(entry.method, "ff");
    assert!(entry.retry_at >= entry.created + 8);
    let cli = |args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(temp.path())
            .env("OPENGIT_CONFIG_DIR", temp.path().join("cfg"))
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .env("OPENGIT_TOKEN", &a)
            .args(["mr", "-R", "alice/blocked"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let out = String::from_utf8(output.stdout).unwrap();
        assert!(!out.contains(&a));
        assert!(!out.contains("token"));
        assert!(!out.contains("digest"));
        out
    };
    assert!(cli(&["queue"]).contains("linear_merge_impossible"));
    assert!(cli(&["queue", "--json"]).contains("\"failures\":1"));
    // 跨过一次正常轮询，确认没有每两秒重复执行失败项。
    sleep(Duration::from_millis(2400)).await;
    assert_eq!(
        call!(c, &a, list_merge_queue, page(&key.repo, "")).entries,
        std::slice::from_ref(&entry)
    );
    assert!(cli(&["retry", "1", "--json"]).contains("\"retry_requested\":true"));
    let next = wait_failure(&mut c, &a, &key.repo, 2).await;
    assert!(next.retry_at >= entry.retry_at + 8);

    // 用新的受限凭据排队，将其撤销后由仓库所有者要求重试，原凭据不能被替换。
    let original = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: key.repo.clone(),
            role: 4,
            scopes: vec!["reviews:write".into()],
            ..Default::default()
        }
    );
    let status = call!(c, &a, merge_status, key.clone());
    call!(c, &a, cancel_merge, key.clone());
    call!(
        c,
        &original.token,
        merge_with,
        MergePlan {
            method: "ff".into(),
            enqueue: true,
            spec: Some(MergeSpec {
                repo: key.repo.clone(),
                number: 1,
                head: status.head,
                base: status.base,
                squash: false
            })
        }
    );
    wait_failure(&mut c, &a, &key.repo, 1).await;
    call!(c, &a, revoke_token, Key { id: original.id });
    call!(c, &a, retry_merge, key.clone());
    timeout(Duration::from_secs(8), async {
        while !call!(c, &a, list_merge_queue, page(&key.repo, ""))
            .entries
            .is_empty()
        {
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("revoked queue credential must cause cancellation");
    assert_eq!(call!(c, &a, get_item, key).state, "open");
}

#[tokio::test]
async fn queue_backoff_survives_restart() {
    let temp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(temp.path()).await;
    let a = activate(&mut c).await;
    let key = enqueue(&mut c, &a, "restart", 1, "ff").await;
    let before = wait_failure(&mut c, &a, &key.repo, 1).await;
    drop(c);
    drop(server);

    let (_server, mut c) = start(temp.path()).await;
    let after = call!(c, &a, list_merge_queue, page(&key.repo, ""));
    assert_eq!(after.entries.len(), 1);
    assert_eq!(after.entries[0].failures, 1);
    assert_eq!(after.entries[0].retry_at, before.retry_at);
    assert!(matches!(
        after.entries[0].state.as_str(),
        "backoff" | "retry_due"
    ));
    call!(c, &a, cancel_merge, key);
}
