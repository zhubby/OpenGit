// [INPUT]: 临时实例和生成的客户端
// [OUTPUT]: 激活密钥、拒绝路径、WAL 快照、格式保护和并发验收
// [POS]: 与正常旅程分开，故障只注入临时数据
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[tokio::test]
async fn backup_includes_wal_with_an_old_reader() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("data");
    let (server, mut c) = start(&dir).await;
    activate(&mut c).await;
    drop(server);
    let db = dir.join("meta.db");
    let reader = rusqlite::Connection::open(&db).unwrap();
    reader
        .execute_batch("BEGIN; SELECT * FROM settings;")
        .unwrap();
    let writer = rusqlite::Connection::open(&db).unwrap();
    writer
        .execute("INSERT INTO settings VALUES('test-wal','latest')", [])
        .unwrap();
    let backup = tmp.path().join("backup");
    let result = Command::new(SERVER)
        .env("OPENGIT_DATA", &dir)
        .arg("backup")
        .arg(&backup)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let saved = rusqlite::Connection::open(backup.join("meta.db")).unwrap();
    let value: String = saved
        .query_row(
            "SELECT value FROM settings WHERE key='test-wal'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(value, "latest");
}

#[tokio::test]
async fn transfer_hides_private_repositories() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    for accept in [false, true] {
        for repo in [&r.id, "alice/demo", "alice/absent"] {
            let transfer = Transfer {
                repo: repo.into(),
                owner: "bob".into(),
                accept,
            };
            let status = c.transfer_repository(req(&b, transfer)).await.unwrap_err();
            assert_eq!(status.code(), Code::NotFound);
        }
    }
}

#[tokio::test]
async fn replay_rechecks_release_permission() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    );
    let grant = |role| Grant {
        repo: r.id.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    let retry = || {
        let mut request = req(
            &b,
            Release {
                repo: r.id.clone(),
                tag: "v1".into(),
                draft: true,
                ..Default::default()
            },
        );
        request
            .metadata_mut()
            .insert("idempotency-key", "draft".parse().unwrap());
        request
    };
    call!(c, &a, set_collaborator, grant(4));
    let first = c.create_release(retry()).await.unwrap().into_inner();
    assert_eq!(first, c.create_release(retry()).await.unwrap().into_inner());
    call!(c, &a, set_collaborator, grant(1));
    assert_eq!(
        c.create_release(retry()).await.unwrap_err().code(),
        Code::PermissionDenied
    );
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

#[tokio::test]
async fn privileges_and_lifecycle() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    assert!(
        c.activate(Signup {
            login: "bad".into(),
            secret: SECRET.into()
        })
        .await
        .is_err()
    );
    assert!(c.list_users(Page::default()).await.is_err());
    let b = invite(&mut c, &a).await;
    let x = NewRepo {
        name: "demo".into(),
        ..Default::default()
    };
    let mut other = c.clone();
    let (result1, result2) = tokio::join!(
        c.create_repository(req(&a, x.clone())),
        other.create_repository(req(&a, x))
    );
    assert_ne!(result1.is_ok(), result2.is_ok());
    let mut r = result1.or(result2).unwrap().into_inner();
    let repo = Repo { repo: r.id.clone() };
    let token = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: r.id.clone(),
            role: 1,
            ..Default::default()
        }
    );
    assert!(
        c.create_repository(req(
            &token.token,
            NewRepo {
                name: "x".into(),
                ..Default::default()
            }
        ))
        .await
        .is_err()
    );
    assert!(
        c.delete_repository(req(&token.token, repo.clone()))
            .await
            .is_err()
    );
    call!(c, &a, revoke_token, Key { id: token.id });
    assert_eq!(
        c.get_repository(req(&token.token, repo.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    let mut patch = RepoPatch {
        repo: r.id.clone(),
        version: r.version,
        archived: Some(true),
        name: Some("new".into()),
        ..Default::default()
    };
    r = call!(c, &a, update_repository, patch.clone());
    assert!(
        c.get_repository(req(
            &a,
            Repo {
                repo: "alice/demo".into()
            }
        ))
        .await
        .is_err()
    );
    assert!(
        c.create_issue(req(
            &a,
            NewItem {
                repo: r.id.clone(),
                title: "archived".into(),
                ..Default::default()
            }
        ))
        .await
        .is_err()
    );
    assert_eq!(
        c.update_repository(req(&a, patch.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    patch.archived = Some(false);
    patch.version = r.version;
    call!(c, &a, update_repository, patch);
    let mut t = Transfer {
        repo: r.id.clone(),
        owner: "bob".into(),
        accept: false,
    };
    call!(c, &a, transfer_repository, t.clone());
    t.accept = true;
    call!(c, &b, transfer_repository, t);
    assert!(c.get_repository(req(&a, repo.clone())).await.is_err());
    call!(c, &b, delete_repository, repo.clone());
    assert!(c.get_repository(req(&b, repo.clone())).await.is_err());
    assert!(c.purge_repository(req(&b, repo.clone())).await.is_err());
    call!(c, &b, restore_repository, repo);
}

#[tokio::test]
async fn stream_and_snapshot() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    )
    .id;
    let query = EventQuery {
        repo: repo.clone(),
        ..Default::default()
    };
    let page = call!(c, &a, list_events, query.clone());
    let mut watch = call!(
        c,
        &a,
        subscribe,
        EventQuery {
            after: page.events.last().unwrap().id,
            epoch: page.epoch,
            ..query.clone()
        }
    );
    let mut item = call!(
        c,
        &a,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "第一项".into(),
            ..Default::default()
        }
    );
    let event = tokio::time::timeout(std::time::Duration::from_secs(5), watch.message())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(event.action, "issue.created");
    drop(watch);
    let mut patch = EditItem {
        repo: repo.clone(),
        number: item.number,
        version: item.version,
        state: Some("closed".into()),
        ..Default::default()
    };
    item = call!(c, &a, update_item, patch.clone());
    assert!(c.update_item(req(&a, patch.clone())).await.is_err());
    patch.version = item.version;
    patch.state = Some("open".into());
    call!(c, &a, update_item, patch);
    let records = call!(
        c,
        &a,
        list_events,
        EventQuery {
            after: event.id,
            epoch: event.epoch,
            ..query.clone()
        }
    );
    assert_eq!(records.events.len(), 2);
    assert_eq!(
        c.list_events(req(
            &a,
            EventQuery {
                after: 1,
                epoch: "old".into(),
                ..query
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::OutOfRange
    );
    let code = CodeQuery {
        repo: repo.clone(),
        action: "file".into(),
        path: "README.md".into(),
        ..Default::default()
    };
    assert_eq!(call!(c, &a, read_code, code.clone()).data, b"# demo\n");
    assert!(
        c.read_code(req(
            &a,
            CodeQuery {
                path: "../HEAD".into(),
                ..code.clone()
            }
        ))
        .await
        .is_err()
    );
    let mut archive = call!(c, &a, archive, code);
    let mut size = 0;
    while let Some(x) = archive.message().await.unwrap() {
        size += x.data.len();
    }
    assert!(size > 512);
    let mut export = call!(c, &a, export, Repo { repo });
    let mut out = vec![];
    while let Some(x) = export.message().await.unwrap() {
        out.extend(x.data);
    }
    let data = String::from_utf8(out).unwrap();
    assert!(data.contains("第一项") && !data.contains(&a));
}

#[tokio::test]
async fn subscriptions_share_stream_capacity() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let token = activate(&mut c).await;
    let repo = call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "subscriptions".into(),
            ..Default::default()
        }
    )
    .id;
    let query = EventQuery {
        repo,
        ..Default::default()
    };
    let mut streams = Vec::new();
    for _ in 0..8 {
        streams.push(c.subscribe(req(&token, query.clone())).await.unwrap());
    }
    assert_eq!(
        c.subscribe(req(&token, query.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    drop(streams);
    for _ in 0..20 {
        if c.subscribe(req(&token, query.clone())).await.is_ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("stream capacity was not released after subscriptions closed");
}

#[tokio::test]
async fn stale_approvals_conflict_and_replay() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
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
    call!(c, &a, set_collaborator, grant(5));
    let ci = call!(
        c,
        &b,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            service: true,
            role: 1,
            ..Default::default()
        }
    );
    let start = call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/topic".into(),
            target: "main".into(),
            ..Default::default()
        }
    )
    .oid;
    let change = |branch: &str, expected: &str, message: &str| FileChange {
        repo: repo.clone(),
        branch: branch.into(),
        path: "README.md".into(),
        expected: expected.into(),
        content: message.as_bytes().into(),
        message: message.into(),
        ..Default::default()
    };
    let head = call!(c, &a, commit_file, change("topic", &start, "feature")).oid;
    let key = ItemKey {
        repo: repo.clone(),
        number: 1,
    };
    let mr = call!(
        c,
        &a,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            head: "topic".into(),
            base: "main".into(),
            title: "first".into(),
            ..Default::default()
        }
    );
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: repo.clone(),
            approvals: 1,
            checks: vec![format!("{}/Build", ci.id)],
            ..Default::default()
        }
    );
    call!(
        c,
        &b,
        review,
        Decision {
            repo: repo.clone(),
            number: mr.number,
            head: head.clone(),
            verdict: "approve".into(),
            ..Default::default()
        }
    );
    call!(
        c,
        &ci.token,
        report_check,
        Check {
            repo: repo.clone(),
            oid: head.clone(),
            name: "build".into(),
            run: 1,
            status: "success".into(),
            ..Default::default()
        }
    );
    let ready = call!(c, &a, merge_status, key.clone());
    assert_eq!(ready.approvals, 1);
    assert!(ready.reasons.is_empty());
    call!(c, &a, set_collaborator, grant(0));
    let revoked = call!(c, &a, merge_status, key.clone());
    assert_eq!(revoked.approvals, 0);
    assert!(revoked.reasons.contains(&format!("check {}/build", ci.id)));
    call!(c, &a, set_collaborator, grant(3));
    let new = call!(c, &a, commit_file, change("topic", &head, "new")).oid;
    assert_eq!(call!(c, &a, merge_status, key.clone()).approvals, 0);
    assert_eq!(
        c.merge(req(
            &a,
            MergeSpec {
                repo: repo.clone(),
                number: 1,
                head,
                base: start.clone(),
                squash: true
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::Aborted
    );
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: repo.clone(),
            ..Default::default()
        }
    );
    let base = call!(c, &a, commit_file, change("main", &start, "conflict")).oid;
    assert!(
        call!(c, &a, merge_status, key.clone())
            .reasons
            .contains(&"conflict".into())
    );
    assert!(
        c.merge(req(
            &a,
            MergeSpec {
                repo: repo.clone(),
                number: 1,
                head: new.clone(),
                base: base.clone(),
                squash: true
            }
        ))
        .await
        .is_err()
    );
    // 模拟 Git 已推进、SQLite 事务尚未提交时主机掉电。
    drop(server);
    let dir = tmp.path().join("repos").join(&repo);
    git(
        &dir,
        "",
        "",
        &["update-ref", "refs/heads/main", &new, &base],
        true,
    );
    let op=serde_json::json!({"uid":"crash","actor":"alice","merge":1,"changes":[{"key":"refs/heads/main","old":base,"new":new}]}).to_string();
    let pending = tmp.path().join("pending").join(&repo);
    fs::write(&pending, &op).unwrap();
    for _ in 0..2 {
        let (server, mut c) = super::start(tmp.path()).await;
        let item = call!(c, &a, get_item, key.clone());
        assert_eq!(item.state, "merged");
        assert_eq!(item.merged_oid, new);
        assert_eq!(
            call!(c, &a, timeline, key.clone())
                .events
                .iter()
                .filter(|e| e.action == "mr.merged")
                .count(),
            1
        );
        drop(server);
        fs::write(&pending, &op).unwrap();
    }
}

#[tokio::test]
async fn recovery_keeps_intent_when_git_is_unavailable() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let a = activate(&mut c).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    );
    drop(server);
    let dir = root.join("repos").join(&r.id);
    let pending = root.join("pending").join(&r.id);
    let op = serde_json::json!({"uid":"offline","actor":"alice","merge":0,
        "changes":[{"key":"refs/heads/topic","old":"0".repeat(40),
            "new":git(&dir,"","",&["rev-parse","HEAD"],true)}]});
    fs::write(&pending, op.to_string()).unwrap();
    let verify = || {
        Command::new(SERVER)
            .env("OPENGIT_DATA", root)
            .arg("verify")
            .output()
            .unwrap()
            .status
            .success()
    };
    let moved = root.join("unavailable");
    fs::rename(&dir, &moved).unwrap();
    assert!(!verify());
    assert!(pending.exists());
    fs::rename(&moved, &dir).unwrap();
    assert!(verify());
    assert!(!pending.exists());
}

#[test]
fn bootstrap_rejects_invalid_sources_before_creating_database() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("instance");
    let file = tmp.path().join("bootstrap");
    fs::write(&file, "short\n").unwrap();
    for both in [false, true] {
        let mut command = Command::new(SERVER);
        command
            .env("OPENGIT_DATA", &root)
            .env("OPENGIT_BOOTSTRAP_FILE", &file)
            .env_remove("OPENGIT_BOOTSTRAP");
        if both {
            fs::write(&file, SECRET).unwrap();
            command.env("OPENGIT_BOOTSTRAP", SECRET);
        }
        let result = command.output().unwrap();
        assert!(!result.status.success());
        assert!(!root.join("meta.db").exists());
        assert!(!String::from_utf8_lossy(&result.stderr).contains(SECRET));
    }
}

#[test]
fn reject_foreign_database() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("meta.db");
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute_batch("CREATE TABLE unrelated(id); PRAGMA user_version=1;")
        .unwrap();
    let result = Command::new(SERVER)
        .env("OPENGIT_DATA", tmp.path())
        .env("OPENGIT_BOOTSTRAP", SECRET)
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(
        String::from_utf8_lossy(&result.stderr).contains("unsupported OpenGit database format")
    );
    let count: i64 = db
        .query_row("SELECT count(*) FROM sqlite_schema", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn fresh_instance_and_damaged_backup() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("instance");
    let (s, mut c) = start(&dir).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    )
    .id;
    let mut rel = call!(
        c,
        &a,
        create_release,
        Release {
            repo: repo.clone(),
            tag: "v1".into(),
            draft: true,
            ..Default::default()
        }
    );
    let asset = Asset {
        repo: repo.clone(),
        tag: "v1".into(),
        name: "file".into(),
        size: 10,
        ..Default::default()
    };
    let frames = tokio_stream::iter([Chunk {
        meta: Some(asset),
        data: vec![],
    }]);
    assert_eq!(
        c.upload(req(&a, frames)).await.unwrap_err().code(),
        Code::InvalidArgument
    );
    assert!(
        call!(
            c,
            &a,
            list_assets,
            ReleaseKey {
                repo: repo.clone(),
                tag: "v1".into()
            }
        )
        .assets
        .is_empty()
    );
    rel.draft = false;
    let published = call!(c, &a, update_release, rel);
    assert!(
        c.change_ref(req(
            &a,
            RefChange {
                repo,
                name: "refs/tags/v1".into(),
                expected: published.oid,
                target: String::new()
            }
        ))
        .await
        .is_err()
    );
    let backup = tmp.path().join("backup");
    let backup_op = || {
        Command::new(SERVER)
            .env("OPENGIT_DATA", &dir)
            .arg("backup")
            .arg(&backup)
            .output()
            .unwrap()
            .status
            .success()
    };
    assert!(!backup_op());
    drop(s);
    assert!(backup_op());
    fs::write(backup.join("meta.db"), "damaged").unwrap();
    let dest = tmp.path().join("dest");
    let result = Command::new(SERVER)
        .env("OPENGIT_DATA", &dest)
        .env("OPENGIT_RECOVERY_TOKEN", SECRET)
        .arg("restore")
        .arg(&backup)
        .output()
        .unwrap();
    assert!(!result.status.success() && !dest.exists());
    let db = rusqlite::Connection::open(dir.join("meta.db")).unwrap();
    db.execute_batch("PRAGMA user_version=99").unwrap();
    drop(db);
    for action in ["verify", "gc", "recover-admin"] {
        assert!(
            !Command::new(SERVER)
                .env("OPENGIT_DATA", &dir)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .arg(action)
                .output()
                .unwrap()
                .status
                .success(),
            "{action} accepted a newer database"
        );
    }
    assert!(
        !Command::new(SERVER)
            .env("OPENGIT_DATA", dir)
            .output()
            .unwrap()
            .status
            .success()
    );
}
