// [INPUT]: 独立实例、同一令牌的并发仓库写、SQLite 和 PostgreSQL 的真实锁等待
// [OUTPUT]: SQLite WAL 和重启回读、跨仓进度、后台任务领取与索引写入、导入心跳和进度鉴权、最新事件快照与续读、编号、审计、锁超时下的引用一致性、幂等键与操作回执
// [POS]: 两种数据库共用写入测试，仅在临时实例内主动阻塞写事务
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::time::Duration;
use tokio::time::{sleep, timeout};

fn issue(repo: &str, title: &str) -> NewItem {
    NewItem {
        repo: repo.into(),
        title: title.into(),
        ..Default::default()
    }
}

async fn change(c: &mut Client, a: &str, repo: &str) -> FileChange {
    let expected = call!(
        c,
        a,
        read_code,
        CodeQuery {
            repo: repo.into(),
            revision: "main".into(),
            action: "tree".into(),
            ..Default::default()
        }
    )
    .oid;
    FileChange {
        repo: repo.into(),
        branch: "main".into(),
        message: "edit".into(),
        expected,
        path: "demo".into(),
        content: b"edit".to_vec(),
        ..Default::default()
    }
}

#[tokio::test]
async fn repository_writers() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let left = upkeep::create(&mut c, &a, "left").await;
    let right = upkeep::create(&mut c, &a, "right").await;
    let mut writers = Vec::new();
    for i in 0..16 {
        let repo = match i % 4 {
            0 => &left,
            1 => &right,
            2 => "ALICE/Left",
            _ => "Alice/right",
        };
        let mut writer = c.clone();
        let q = req(&a, issue(repo, &format!("write {i}")));
        writers.push(tokio::spawn(async move {
            writer.create_issue(q).await.unwrap().into_inner()
        }));
    }
    let mut numbers = [vec![], vec![]];
    for writer in writers {
        let item = writer.await.unwrap();
        assert!(item.repo == left || item.repo == right);
        numbers[usize::from(item.repo == right)].push(item.number);
    }
    for mut group in numbers {
        group.sort_unstable();
        assert_eq!(group, (1..=8).collect::<Vec<_>>());
    }
    let edit = change(&mut c, &a, &left).await;
    let mut alias = edit.clone();
    alias.repo = "ALICE/left".into();
    alias.content = b"other".to_vec();
    let mut other = c.clone();
    let (first, second) = tokio::join!(
        c.commit_file(req(&a, edit)),
        other.commit_file(req(&a, alias))
    );
    let (ok, err) = if first.is_ok() {
        (first, second)
    } else {
        (second, first)
    };
    let winner = ok.unwrap().into_inner().oid;
    assert_eq!(err.unwrap_err().code(), Code::Aborted);
    assert_eq!(change(&mut c, &a, &left).await.expected, winner);

    // 幂等键的命名空间覆盖同一令牌、同一方法的所有仓库。
    let keyed = |repo: &str| {
        let mut q = req(&a, issue(repo, "one key"));
        q.metadata_mut()
            .insert("idempotency-key", "shared".parse().unwrap());
        q
    };
    let (l, r) = tokio::join!(
        c.create_issue(keyed(&left)),
        other.create_issue(keyed(&right))
    );
    let (ok, err) = if l.is_ok() { (l, r) } else { (r, l) };
    let saved = ok.unwrap().into_inner();
    assert_eq!(err.unwrap_err().code(), Code::Aborted);
    assert_eq!(
        c.create_issue(keyed(&saved.repo))
            .await
            .unwrap()
            .into_inner(),
        saved
    );
    let events = call!(
        c,
        &a,
        audit,
        EventQuery {
            limit: 200,
            ..Default::default()
        }
    )
    .events;
    assert_eq!(
        events
            .iter()
            .filter(|v| v.action == "issue.created")
            .count(),
        17
    );
    assert_eq!(events.iter().filter(|v| v.action == "push").count(), 1);
    assert!(events.windows(2).all(|v| v[0].id < v[1].id));
}

#[tokio::test]
async fn latest_repository_events() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = upkeep::create(&mut c, &a, "recent").await;
    let other = upkeep::create(&mut c, &a, "other").await;
    if env::var("OPENGIT_DATABASE").as_deref() != Ok("postgres") {
        // 在隔离实例中使后续事件超过 JavaScript 安全整数，验证编号未截断。
        rusqlite::Connection::open(tmp.path().join("meta.db"))
            .unwrap()
            .execute(
                "UPDATE sqlite_sequence SET seq=9007199254740992 WHERE name='events'",
                [],
            )
            .unwrap();
    }
    for n in 1..=205 {
        call!(c, &a, create_issue, issue(&repo, &format!("item {n}")));
    }
    call!(c, &a, create_issue, issue(&other, "unrelated"));
    let query = EventQuery {
        repo: repo.clone(),
        limit: 5,
        latest: true,
        ..Default::default()
    };
    let page = call!(c, &a, list_events, query.clone());
    assert_eq!(
        page.events.iter().map(|e| e.number).collect::<Vec<_>>(),
        [201, 202, 203, 204, 205]
    );
    assert!(!page.epoch.is_empty());
    assert!(
        page.events
            .iter()
            .all(|e| e.repo == repo && e.epoch == page.epoch)
    );
    if env::var("OPENGIT_DATABASE").as_deref() != Ok("postgres") {
        assert!(page.events[0].id > 9_007_199_254_740_992);
    }
    assert!(matches!(
        c.list_events(req(&b, query.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound | Code::PermissionDenied
    ));
    let last = page.events.last().unwrap().id;
    for invalid in [
        EventQuery {
            after: last,
            ..query.clone()
        },
        EventQuery {
            epoch: page.epoch.clone(),
            ..query.clone()
        },
    ] {
        assert_eq!(
            c.list_events(req(&a, invalid)).await.unwrap_err().code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(
        c.audit(req(&a, query.clone())).await.unwrap_err().code(),
        Code::InvalidArgument
    );
    assert_eq!(
        c.subscribe(req(&a, query.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    call!(c, &a, create_issue, issue(&repo, "after snapshot"));
    let next = call!(
        c,
        &a,
        list_events,
        EventQuery {
            latest: false,
            epoch: page.epoch,
            after: last,
            ..query
        }
    );
    assert_eq!(next.events.len(), 1);
    assert_eq!(next.events[0].number, 206);
}

#[tokio::test]
async fn sqlite_writer_wait_and_restart() {
    if env::var("OPENGIT_DATABASE").as_deref() == Ok("postgres") {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = upkeep::create(&mut c, &a, "busy").await;
    let seed = call!(c, &a, create_issue, issue(&repo, "visible"));
    let wal = tmp.path().join("meta.db-wal");
    assert!(wal.metadata().unwrap().len() > 0);
    let lock = rusqlite::Connection::open(tmp.path().join("meta.db")).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let mut writes = Vec::new();
    for i in 0..12 {
        let mut writer = c.clone();
        let q = req(&a, issue(&repo, &format!("held-{i}")));
        writes.push(tokio::spawn(async move {
            writer.create_issue(q).await.unwrap().into_inner()
        }));
    }
    sleep(Duration::from_millis(100)).await;
    assert!(writes.iter().all(|task| !task.is_finished()));
    let key = |number| ItemKey {
        repo: repo.clone(),
        number,
    };
    let read = timeout(Duration::from_secs(2), c.get_item(req(&a, key(1)))).await;
    assert_eq!(read.unwrap().unwrap().into_inner(), seed);
    let identity = timeout(Duration::from_secs(2), c.profile(req(&a, User::default())))
        .await
        .expect("profile reads must bypass the SQLite writer");
    assert_eq!(identity.unwrap().into_inner().login, "alice");
    lock.execute_batch("ROLLBACK").unwrap();
    drop(lock);
    let mut saved = Vec::new();
    for write in writes {
        saved.push(write.await.unwrap());
    }
    saved.sort_by_key(|item| item.number);
    assert!(wal.is_file());
    drop(server);
    let (_server, mut c) = start(tmp.path()).await;
    for (index, item) in saved.into_iter().enumerate() {
        assert_eq!(item.number, index as i64 + 2);
        assert_eq!(call!(c, &a, get_item, key(item.number)), item);
    }
}

// pg_stat_activity 在同一事务下可复用旧快照，pg_locks 每次读取当前等待队列。
async fn wait_blocked(db: &tokio_postgres::Client, advisory: bool) {
    timeout(Duration::from_secs(3), async {
        loop {
            let waiting: bool = db
                .query_one(
                    "SELECT EXISTS (
                    SELECT 1 FROM pg_locks WHERE NOT granted AND
                    CASE WHEN $1 THEN locktype='advisory' AND
                      database=(SELECT oid FROM pg_database WHERE datname=current_database())
                    ELSE pg_backend_pid()=ANY(pg_blocking_pids(pid)) END
                )",
                    &[&advisory],
                )
                .await
                .unwrap()
                .get(0);
            if waiting {
                break;
            }
            sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("writer must reach its database lock");
}

// 持有全局写屏障时，内置索引任务仍须能领取、重建并完成。
async fn check_index_worker(db: &tokio_postgres::Client, repo: &str, head: &str) {
    db.batch_execute("BEGIN; SELECT pg_advisory_xact_lock(1330071892); SAVEPOINT before_claim; SELECT pg_advisory_xact_lock(1330071894)")
        .await.unwrap();
    let payload = serde_json::json!({"repo":repo,"revision":head,"full":true}).to_string();
    // 在独立事务中发布任务，再仅释放领取锁。
    let (publisher, connection) = tokio_postgres::connect(
        &env::var("OPENGIT_DATABASE_URL").unwrap(),
        tokio_postgres::NoTls,
    )
    .await
    .unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    publisher
        .execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,created,updated)
         VALUES('barrier-test','alice','search.index',$1,'queued',0,0)",
            &[&payload],
        )
        .await
        .unwrap();
    timeout(Duration::from_secs(4), async {
        loop {
            if db.query_one("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted AND locktype='advisory' AND objid=1330071894 AND pg_backend_pid()=ANY(pg_blocking_pids(pid)))", &[]).await.unwrap().get::<_,bool>(0) {
                break;
            }
            sleep(Duration::from_millis(30)).await;
        }
    }).await.expect("worker must respect the claim lock");
    db.batch_execute("ROLLBACK TO SAVEPOINT before_claim")
        .await
        .unwrap();
    timeout(Duration::from_secs(4), async {
        loop {
            let done: bool = db
                .query_one(
                    "SELECT state='succeeded' FROM platform_tasks WHERE id='barrier-test'",
                    &[],
                )
                .await
                .unwrap()
                .get(0);
            if done {
                break;
            }
            sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .expect("indexing must progress during a global write");
    db.batch_execute("ROLLBACK").await.unwrap();
}

// 进度轮询读取资料和偏好。修改显示名称和带幂等键的请求仍走原写入路径。
async fn check_progress_auth(c: &mut Client, db: &tokio_postgres::Client, a: &str) {
    let before = call!(c, a, profile, User::default());
    let keyed = || {
        let mut request = req(a, User::default());
        request
            .metadata_mut()
            .insert("idempotency-key", "profile-read".parse().unwrap());
        request
    };
    db.batch_execute("BEGIN; SELECT pg_advisory_xact_lock_shared(1330071892)")
        .await
        .unwrap();
    let mut editor = c.clone();
    let edit = req(
        a,
        User {
            display: "Edited".into(),
            ..Default::default()
        },
    );
    let update = tokio::spawn(async move { editor.profile(edit).await });
    let mut recorder = c.clone();
    let record = keyed();
    let receipt = tokio::spawn(async move { recorder.profile(record).await });
    timeout(Duration::from_secs(2), async {
        loop {
            let waiting: i64 = db.query_one(
                "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=1330071892
                 AND mode='ExclusiveLock' AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))",
                &[],
            ).await.unwrap().get(0);
            if waiting >= 2 { break; }
            sleep(Duration::from_millis(15)).await;
        }
    }).await.expect("both the edit and the receipt must wait for publication");
    timeout(Duration::from_secs(2), async {
        let mut preferences = c.clone();
        let (profile, prefs) = tokio::join!(
            c.profile(req(a, User::default())),
            preferences.get_user_preferences(req(a, Empty {}))
        );
        assert_eq!(profile.unwrap().into_inner(), before);
        prefs.unwrap();
        assert_eq!(
            call!(
                c,
                a,
                profile,
                User {
                    login: before.login.clone(),
                    ..Default::default()
                }
            ),
            before
        );
        assert_eq!(
            c.profile(User::default()).await.unwrap_err().code(),
            tonic::Code::Unauthenticated
        );
    })
    .await
    .expect("progress authorization must not wait for Git publication");
    assert!(!update.is_finished() && !receipt.is_finished());
    db.batch_execute("ROLLBACK").await.unwrap();
    assert_eq!(
        update.await.unwrap().unwrap().into_inner().display,
        "Edited"
    );
    // Profile 不在可重放方法名单内，不能因读取优化接受此键。
    assert_eq!(
        receipt.await.unwrap().unwrap_err().code(),
        Code::InvalidArgument
    );
    assert_eq!(call!(c, a, profile, User::default()).display, "Edited");
}

// 模拟 Git 发布期间的共享写屏障。外部导入进程的两次心跳 RPC 都应在释放锁前完成。
async fn check_import_heartbeat(c: &mut Client, db: &tokio_postgres::Client, a: &str) {
    let worker = call!(
        c,
        a,
        mint_token,
        TokenSpec {
            role: 5,
            service: true,
            ..Default::default()
        }
    );
    let task = call!(
        c,
        a,
        submit_platform_task,
        PlatformTaskSubmit {
            kind: "repository.import".into(),
            payload: "{}".into(),
            ..Default::default()
        }
    );
    let claim = call!(
        c,
        &worker.token,
        claim_platform_task,
        PlatformTaskClaimRequest { kind: task.kind }
    );
    assert_eq!(claim.id, task.id);
    let lease = PlatformTaskLease {
        id: claim.id,
        lease_token: claim.lease_token,
    };
    db.batch_execute("BEGIN; SELECT pg_advisory_xact_lock_shared(1330071892)")
        .await
        .unwrap();
    // 取消写入等待全局独占锁，心跳必须能读取当前已提交状态并续租。
    let mut owner = c.clone();
    let cancel = req(a, PlatformTaskKey { id: task.id });
    let waiting = tokio::spawn(async move { owner.cancel_platform_task(cancel).await });
    wait_blocked(db, true).await;
    timeout(Duration::from_secs(3), async {
        assert!(!call!(c, &worker.token, is_platform_task_cancelled, lease.clone()).applied);
        assert!(call!(c, &worker.token, renew_platform_task, lease.clone()).applied);
    })
    .await
    .expect("an import heartbeat must not wait for Git publication");
    assert!(!waiting.is_finished());
    db.batch_execute("ROLLBACK").await.unwrap();
    assert_eq!(
        waiting.await.unwrap().unwrap().into_inner().state,
        "cancelled"
    );
    assert!(call!(c, &worker.token, is_platform_task_cancelled, lease.clone()).applied);
    assert!(!call!(c, &worker.token, renew_platform_task, lease).applied);
}

#[tokio::test]
async fn postgres_write_barriers() {
    if env::var("OPENGIT_DATABASE").as_deref() != Ok("postgres") {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let backups = tempfile::tempdir().unwrap();
    let (_server, mut c, _) =
        launch_configured(tmp.path(), false, 0, 0, Some(backups.path())).await;
    let a = activate(&mut c).await;
    let left = upkeep::create(&mut c, &a, "left").await;
    let right = upkeep::create(&mut c, &a, "right").await;
    let item = call!(c, &a, create_issue, issue(&left, "first"));
    let (db, conn) = tokio_postgres::connect(
        &env::var("OPENGIT_DATABASE_URL").unwrap(),
        tokio_postgres::NoTls,
    )
    .await
    .unwrap();
    tokio::spawn(async move { conn.await.unwrap() });
    check_index_worker(&db, &left, &change(&mut c, &a, &left).await.expected).await;
    check_import_heartbeat(&mut c, &db, &a).await;
    check_progress_auth(&mut c, &db, &a).await;
    db.batch_execute("BEGIN").await.unwrap();
    db.query_one(
        "SELECT number FROM items WHERE repo=$1 AND number=1 FOR UPDATE",
        &[&left],
    )
    .await
    .unwrap();
    let mut writer = c.clone();
    let q = req(
        &a,
        EditItem {
            repo: left.clone(),
            number: 1,
            version: item.version,
            title: Some("held".into()),
            ..Default::default()
        },
    );
    let held = tokio::spawn(async move { writer.update_item(q).await });
    wait_blocked(&db, false).await;
    let mut alias = c.clone();
    let q = req(&a, issue("ALICE/left", "wait"));
    let same = tokio::spawn(async move { alias.create_issue(q).await });
    wait_blocked(&db, true).await;
    timeout(Duration::from_secs(2), async {
        assert_eq!(
            call!(c, &a, create_issue, issue(&right, "parallel")).number,
            1
        );
        let edit = change(&mut c, &a, &right).await;
        call!(c, &a, commit_file, edit);
    })
    .await
    .expect("another repository can finish while first is blocked");
    assert!(!same.is_finished());
    let mut owner = c.clone();
    let q = req(
        &a,
        NewRepo {
            name: "exclusive".into(),
            ..Default::default()
        },
    );
    let global = tokio::spawn(async move { owner.create_repository(q).await });
    sleep(Duration::from_millis(120)).await;
    assert!(!global.is_finished());
    db.batch_execute("ROLLBACK").await.unwrap();
    assert_eq!(held.await.unwrap().unwrap().into_inner().title, "held");
    assert_eq!(same.await.unwrap().unwrap().into_inner().number, 2);
    global.await.unwrap().unwrap();
    revocation(&mut c, &db, &a, &right).await;
    ordered_audit(&mut c, &db, &a, &left, &right).await;
    audit_timeout(&mut c, &db, &a, &left, tmp.path()).await;
}

// 模拟另一仓库已写入事件但提交缓慢。拿不到事件锁时不能先更新真实引用。
async fn audit_timeout(
    c: &mut Client,
    db: &tokio_postgres::Client,
    a: &str,
    repo: &str,
    root: &Path,
) {
    let edit = change(c, a, repo).await;
    db.batch_execute("BEGIN; SELECT pg_advisory_xact_lock(1330071893)")
        .await
        .unwrap();
    let mut writer = c.clone();
    let q = req(a, edit.clone());
    let blocked = tokio::spawn(async move { writer.commit_file(q).await });
    wait_blocked(db, true).await;
    let pending = root.join("pending").join(repo);
    assert!(!pending.try_exists().unwrap());
    assert_eq!(
        blocked.await.unwrap().unwrap_err().code(),
        Code::ResourceExhausted
    );
    db.batch_execute("ROLLBACK").await.unwrap();
    assert!(!pending.try_exists().unwrap());
    assert_eq!(change(c, a, repo).await.expected, edit.expected);
    call!(c, a, commit_file, edit);
    call!(
        c,
        a,
        create_backup,
        BackupRequest {
            name: "after-timeout".into()
        }
    );
}

// 让撤权事务已取到全局独占锁、尚未提交。随后发出的写入不能沿用等待前的旧角色。
async fn revocation(c: &mut Client, db: &tokio_postgres::Client, a: &str, repo: &str) {
    let b = invite(c, a).await;
    let grant = |role| Grant {
        repo: repo.into(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, a, set_collaborator, grant(3));
    db.batch_execute("BEGIN; LOCK TABLE grants IN SHARE MODE")
        .await
        .unwrap();
    let mut admin = c.clone();
    let q = req(a, grant(0));
    let revoke = tokio::spawn(async move { admin.set_collaborator(q).await });
    wait_blocked(db, false).await;
    let mut former = c.clone();
    let q = req(&b, issue(repo, "revoked"));
    let write = tokio::spawn(async move { former.create_issue(q).await });
    wait_blocked(db, true).await;
    assert!(!write.is_finished());
    db.batch_execute("ROLLBACK").await.unwrap();
    revoke.await.unwrap().unwrap();
    assert_eq!(write.await.unwrap().unwrap_err().code(), Code::NotFound);
}

// 第一条事件已取得序号，但因 inbox 被锁还不能提交。第二个仓库在取得序号前等待。
async fn ordered_audit(
    c: &mut Client,
    db: &tokio_postgres::Client,
    a: &str,
    left: &str,
    right: &str,
) {
    let first = call!(
        c,
        a,
        audit,
        EventQuery {
            limit: 200,
            ..Default::default()
        }
    )
    .events
    .last()
    .unwrap()
    .id;
    db.batch_execute("BEGIN; LOCK TABLE inbox IN ACCESS EXCLUSIVE MODE")
        .await
        .unwrap();
    let mut one = c.clone();
    let q = req(a, issue(left, "earlier"));
    let earlier = tokio::spawn(async move { one.create_issue(q).await });
    wait_blocked(db, false).await;
    let mut two = c.clone();
    let q = req(a, issue(right, "later"));
    let later = tokio::spawn(async move { two.create_issue(q).await });
    wait_blocked(db, true).await;
    let last: i64 = db
        .query_one("SELECT last_value FROM events_id_seq", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(last, first + 1);
    assert!(
        call!(
            c,
            a,
            audit,
            EventQuery {
                after: first,
                ..Default::default()
            }
        )
        .events
        .is_empty()
    );
    db.batch_execute("ROLLBACK").await.unwrap();
    earlier.await.unwrap().unwrap();
    later.await.unwrap().unwrap();
    let events = call!(
        c,
        a,
        audit,
        EventQuery {
            after: first,
            ..Default::default()
        }
    )
    .events;
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].repo, left);
    assert_eq!(events[1].repo, right);
    assert!(events[0].id < events[1].id);
}

#[tokio::test]
async fn operation_receipt_round_trip_is_bound_to_token_and_key() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "receipt".into(),
            ..Default::default()
        }
    );
    let mut request = req(
        &a,
        NewItem {
            repo: repo.id.clone(),
            title: "once".into(),
            ..Default::default()
        },
    );
    request
        .metadata_mut()
        .insert("idempotency-key", "receipt-1".parse().unwrap());
    let first = c.create_issue(request).await.unwrap().into_inner();
    let receipt = call!(
        c,
        &a,
        get_operation_receipt,
        OperationReceiptQuery {
            method: "create_issue".into(),
            key: "receipt-1".into(),
        }
    );
    assert_eq!(receipt.state, "committed");
    assert_eq!(receipt.repo, repo.id);
    assert_eq!(receipt.method, "create_issue");
    assert_eq!(receipt.key, "receipt-1");
    assert_eq!(receipt.result_type, "opengit.v1.Item");
    assert_eq!(receipt.result, prost::Message::encode_to_vec(&first));
    assert_eq!(receipt.fingerprint.len(), 64);
    assert_eq!(
        c.get_operation_receipt(req(
            &a,
            OperationReceiptQuery {
                method: "create_issue".into(),
                key: "missing".into(),
            },
        ))
        .await
        .unwrap_err()
        .code(),
        Code::NotFound
    );
}
