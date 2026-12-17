// [INPUT]: 真实服务进程、两个私有仓库、等待审批和可直接合并的 MR
// [OUTPUT]: 跨仓队列翻页、公平轮询和失败隔离回归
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
