// [INPUT]: 独立实例、真实 og 和 gRPC 客户端、临时损坏和忙碌仓库
// [OUTPUT]: 定期巡检、手动回收、权限、错误隔离、监控取样、订阅续读限频、64 条订阅下的 Git 与附件分类上限、总量热调整和排队唤醒和重启回读
// [POS]: 服务端空 PATH，支持 SQLite 和独立 PostgreSQL
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::time::Duration;
use tokio::time::{sleep, timeout};

pub(super) async fn create(c: &mut Client, a: &str, name: &str) -> String {
    call!(
        c,
        a,
        create_repository,
        NewRepo {
            name: name.into(),
            readme: true,
            ..Default::default()
        }
    )
    .id
}

pub(super) fn og(
    root: &Path,
    server: &Server,
    token: &str,
    args: &[&str],
    success: bool,
) -> serde_json::Value {
    let output = Command::new(env!("CARGO_BIN_EXE_og"))
        .current_dir(root)
        .env("OPENGIT_CONFIG_DIR", root.join("cfg"))
        .env("OPENGIT_TOKEN", token)
        .env("OPENGIT_HOST", &server.1)
        .env("OPENGIT_PLAINTEXT", "1")
        .args(["admin", "--json"])
        .args(args)
        .output()
        .unwrap();
    assert_eq!(
        output.status.success(),
        success,
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!String::from_utf8_lossy(&output.stdout).contains(token));
    if output.stdout.is_empty() {
        return serde_json::Value::Null;
    }
    serde_json::from_slice(&output.stdout).unwrap()
}

fn unreachable(dir: &Path) -> git2::Oid {
    git2::Repository::open_bare(dir)
        .unwrap()
        .blob(b"unreachable")
        .unwrap()
}

fn exists(dir: &Path, oid: git2::Oid) -> bool {
    git2::Repository::open_bare(dir)
        .unwrap()
        .odb()
        .unwrap()
        .exists(oid)
}

#[tokio::test]
async fn online_maintenance() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let damaged = create(&mut c, &a, "damaged").await;
    let healthy = create(&mut c, &a, "healthy").await;
    let restricted = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            role: 5,
            repo: healthy.clone(),
            name: "scoped".into(),
            ttl: 3600,
            ..Default::default()
        }
    );
    for token in [&b, &restricted.token] {
        assert_eq!(
            c.run_maintenance(req(token, MaintenanceRequest::default()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.get_monitoring(req(token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
    }
    let stats = call!(c, &a, get_monitoring, Empty {});
    assert_eq!(
        (stats.verify_interval_seconds, stats.gc_interval_seconds),
        (0, 0)
    );
    assert!(stats.requests >= 4 && stats.errors >= 4 && stats.active_requests >= 1);
    assert!(stats.peak_requests >= stats.active_requests && stats.requests_per_second > 0.0);
    assert!(stats.max_latency_micros >= stats.p95_latency_micros && stats.mean_latency_micros > 0);
    assert!(stats.total_bytes >= stats.used_bytes + stats.free_bytes && stats.used_bytes > 0);
    assert!(stats.last_gc.is_none() && stats.last_verify.is_none() && !stats.running);
    let dir = root.join("repos").join(&healthy);
    let other = root.join("repos").join(&damaged);
    let healthy_tip = git(&dir, "", "", &["rev-parse", "HEAD"], true);
    let junk = unreachable(&dir);
    let bad_junk = unreachable(&other);
    let head = other.join("HEAD");
    let saved = fs::read(&head).unwrap();
    fs::write(&head, b"ref: refs/heads/missing\n").unwrap();
    let check = og(
        root,
        &server,
        &a,
        &["maintenance", "-R", "alice/healthy"],
        true,
    );
    assert_eq!(check["completed"], 1);
    assert_eq!(check["repo"], healthy);
    assert!(exists(&dir, junk));
    assert!(og(root, &server, &a, &["maintenance", "--gc"], false).is_null());
    assert!(exists(&dir, junk));
    let report = og(root, &server, &a, &["maintenance", "--gc", "--yes"], false);
    assert_eq!(report["completed"], 1);
    assert_eq!(report["failed"], 1);
    assert_eq!(report["issues"][0]["repo"], damaged);
    assert_eq!(report["issues"][0]["reason"], "verify");
    assert!(exists(&other, bad_junk) && !exists(&dir, junk));
    assert_eq!(healthy_tip, git(&dir, "", "", &["rev-parse", "HEAD"], true));
    git(&dir, "", "", &["fsck", "--full"], true);
    fs::write(&head, saved).unwrap();
    let metrics = og(root, &server, &a, &["monitor"], true);
    assert_eq!(metrics["last_gc"], report);
    assert_eq!(metrics["last_verify"], check);
    let events = call!(c, &a, audit, EventQuery::default());
    assert!(events.events.iter().any(|e| e.actor == "alice"
        && e.action == "maintenance.finished"
        && e.detail.contains(report["id"].as_str().unwrap())));
    drop(server);
    let (_server, mut c) = start(root).await;
    let stats = call!(c, &a, get_monitoring, Empty {});
    assert_eq!(stats.last_gc.unwrap().id, report["id"]);
    assert_eq!(stats.last_verify.unwrap().id, check["id"]);
}

#[tokio::test]
async fn scheduled_gc_and_verify() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let a = activate(&mut c).await;
    let id = create(&mut c, &a, "scheduled").await;
    drop(server);
    let dir = root.join("repos").join(&id);
    let junk = unreachable(&dir);
    let (_server, mut c, _) = launch_with_intervals(root, false, 1, 1).await;
    timeout(Duration::from_secs(12), async {
        loop {
            let stats = call!(c, &a, get_monitoring, Empty {});
            assert_eq!(
                (stats.verify_interval_seconds, stats.gc_interval_seconds),
                (1, 1)
            );
            if let (Some(inspect), Some(gc)) = (stats.last_verify, stats.last_gc) {
                assert!(inspect.scheduled && gc.scheduled && !inspect.gc && gc.gc);
                assert_eq!((inspect.completed, gc.completed), (1, 1));
                assert!(inspect.finished >= inspect.started && gc.finished >= gc.started);
                break;
            }
            sleep(Duration::from_millis(75)).await;
        }
    })
    .await
    .unwrap();
    assert!(!exists(&dir, junk));
}

#[tokio::test]
async fn active_streams() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (_server, mut c) = start(root).await;
    let a = activate(&mut c).await;
    let id = create(&mut c, &a, "busy").await;
    let pending = create(&mut c, &a, "pending").await;
    let other = create(&mut c, &a, "idle").await;
    let dir = root.join("repos").join(&id);
    let junk = unreachable(&dir);
    let other_dir = root.join("repos").join(&other);
    let other_junk = unreachable(&other_dir);
    let journal = root.join("pending").join(&pending);
    fs::write(&journal, b"pending").unwrap();
    for push in [false, true] {
        let (tx, rx) = tokio::sync::mpsc::channel(2);
        tx.send(Frame {
            repo: id.clone(),
            push,
            ..Default::default()
        })
        .await
        .unwrap();
        let mut stream = call!(c, &a, git, tokio_stream::wrappers::ReceiverStream::new(rx));
        assert!(stream.message().await.unwrap().unwrap().ready);
        let metrics = call!(c, &a, get_monitoring, Empty {});
        assert_eq!(metrics.active_streams, 1);
        let report = call!(
            c,
            &a,
            run_maintenance,
            MaintenanceRequest {
                gc: true,
                ..Default::default()
            }
        );
        assert_eq!((report.completed, report.failed, report.skipped), (1, 0, 2));
        assert!(
            report
                .issues
                .iter()
                .any(|issue| issue.repo == id && issue.reason == "busy")
        );
        assert!(
            report
                .issues
                .iter()
                .any(|issue| issue.repo == pending && issue.reason == "pending")
        );
        assert!(exists(&dir, junk) && !exists(&other_dir, other_junk));
        drop(tx);
        drop(stream);
        timeout(Duration::from_secs(5), async {
            while call!(c, &a, get_monitoring, Empty {}).active_streams != 0 {
                sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .unwrap();
    }
    fs::remove_file(journal).unwrap();
    // 归档只读第一块，后续内容由背压留在工作线程中。
    let tip = git(&dir, "", "", &["rev-parse", "HEAD"], true);
    call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: id.clone(),
            branch: "main".into(),
            expected: tip,
            path: "large".into(),
            content: vec![17; 3 * 1024 * 1024],
            message: "archive".into(),
            ..Default::default()
        }
    );
    let mut archive = call!(
        c,
        &a,
        archive,
        CodeQuery {
            repo: id.clone(),
            ..Default::default()
        }
    );
    assert!(archive.message().await.unwrap().is_some());
    let report = call!(
        c,
        &a,
        run_maintenance,
        MaintenanceRequest {
            repo: id.clone(),
            gc: true
        }
    );
    assert_eq!(report.skipped, 1);
    assert_eq!(report.issues[0].reason, "busy");
    assert!(exists(&dir, junk));
    while archive.message().await.unwrap().is_some() {}

    let report = call!(
        c,
        &a,
        run_maintenance,
        MaintenanceRequest { repo: id, gc: true }
    );
    assert_eq!(report.completed, 1);
    assert!(!exists(&dir, junk));
}

#[tokio::test]
async fn subscription_polls_do_not_consume_request_quota() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(tmp.path()).await;
    let token = activate(&mut c).await;
    let repo = create(&mut c, &token, "quota").await;
    for title in ["one", "two"] {
        call!(
            c,
            &token,
            create_issue,
            NewItem {
                repo: repo.clone(),
                title: title.into(),
                ..Default::default()
            }
        );
    }
    drop(server);
    // 只允许两次请求。每批一条，读完建仓和两个议题至少需要两次内部复核。
    let mut command = Command::new(SERVER);
    command.env("OPENGIT_RATE_PER_MINUTE", "2");
    let (_server, mut c, _) = spawn_server(tmp.path(), command).await;
    let query = EventQuery {
        repo,
        limit: 1,
        ..Default::default()
    };
    let mut stream = call!(c, &token, subscribe, query.clone());
    for _ in 0..3 {
        timeout(Duration::from_secs(5), stream.message())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
    call!(c, &token, list_events, query.clone());
    let error = c.subscribe(req(&token, query)).await.unwrap_err();
    assert_eq!(error.code(), Code::ResourceExhausted);
    assert!(error.metadata().get("x-opengit-stream-limit").is_none());
}

pub(super) async fn check_transfer_capacity(c: &mut Client, token: &str, repo: &str) {
    // 保持 16 个 Git 会话等待客户端输入，另有 64 个订阅正在运行。
    let mut transfers = Vec::new();
    for _ in 0..16 {
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        tx.send(Frame {
            repo: repo.into(),
            ..Default::default()
        })
        .await
        .unwrap();
        let mut stream = call!(
            c,
            token,
            git,
            tokio_stream::wrappers::ReceiverStream::new(rx)
        );
        assert!(stream.message().await.unwrap().unwrap().ready);
        transfers.push((tx, stream));
    }
    assert_eq!(call!(c, token, stats, Empty {}).active_streams, 80);
    let frame = Frame {
        repo: repo.into(),
        ..Default::default()
    };
    let busy = c
        .git(req(token, tokio_stream::iter([frame])))
        .await
        .unwrap_err();
    assert_eq!(busy.code(), Code::ResourceExhausted);
    // Git 已满，普通文件仍能成功上传。
    let attachment = call!(
        c,
        token,
        upload_issue_attachment,
        tokio_stream::iter([
            IssueAttachmentChunk {
                meta: Some(IssueAttachmentUpload {
                    repo: repo.into(),
                    name: "capacity.txt".into(),
                    size: 1,
                    ..Default::default()
                }),
                data: vec![],
            },
            IssueAttachmentChunk {
                meta: None,
                data: vec![1],
            },
        ])
    );
    assert_eq!(attachment.size, 1);
    let mut settings = call!(c, token, get_system_settings, Empty {});
    settings.total_transfers = 8;
    settings.transfer_wait_ms = 0;
    settings = call!(c, token, update_system_settings, settings);
    assert_eq!(call!(c, token, get_monitoring, Empty {}).active_streams, 80);
    let key = IssueAttachmentKey {
        repo: repo.into(),
        id: attachment.id,
    };
    let busy = c
        .download_issue_attachment(req(token, key.clone()))
        .await
        .unwrap_err();
    assert_eq!(busy.code(), Code::ResourceExhausted);

    // 同一请求在提高总量后继续处理，未绑定的附件进入正常读取权限检查，返回 NotFound。
    settings.transfer_wait_ms = 10_000;
    settings = call!(c, token, update_system_settings, settings);
    let mut client = c.clone();
    let download = client.download_issue_attachment(req(token, key));
    tokio::pin!(download);
    assert!(
        timeout(Duration::from_millis(150), &mut download)
            .await
            .is_err()
    );
    settings.total_transfers = 17;
    call!(c, token, update_system_settings, settings);
    let error = timeout(Duration::from_secs(3), download)
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(error.code(), Code::NotFound);
    assert_eq!(call!(c, token, stats, Empty {}).active_streams, 80);
}
