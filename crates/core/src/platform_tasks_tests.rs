// [INPUT]: 平台任务策略、持久化队列和租约控制面的测试 fixture
// [OUTPUT]: 任务类型注册、并发隔离、单仓发布期间的 gRPC 心跳与撤权、租约 fencing、恢复和重试回归
// [POS]: platform_tasks.rs 的测试模块内容
// [PROTOCOL]: Update this header on change, then check AGENTS.md

    use super::*;
    use std::cell::{Cell, RefCell};

    #[test]
    fn worker_heartbeat_during_repository_write() -> R<()> {
        use opengit_proto::api::open_git_server::OpenGit;

        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let mut db = connect(root.path())?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        let worker = crate::identity::issue(
            &db,
            "alice",
            TokenSpec {
                service: true,
                role: 5,
                ..Default::default()
            },
        )?;
        let user = crate::identity::issue(
            &db,
            "alice",
            TokenSpec {
                role: 5,
                ..Default::default()
            },
        )?;
        let lease = PlatformTaskLease {
            id: id(),
            lease_token: id(),
        };
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,created,updated,lease_until,lease_token)
             VALUES(?,'alice','repository.import','{}','running',?,?,?,?)",
            params![lease.id, now(), now(), now() + 60, lease.lease_token],
        )?;
        let request = |credential: &Credential| {
            let mut req = Request::new(lease.clone());
            req.metadata_mut().insert(
                "authorization",
                format!("Bearer {}", credential.token).parse().unwrap(),
            );
            req
        };
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        // PostgreSQL 持有真实 Git 发布事务的共享写屏障。SQLite 仍然串行写入。
        let publishing = if db.postgres() {
            let tx = db.begin(crate::database::Mode::Repository)?;
            tx.lock_repository("test-repo")?;
            Some(tx)
        } else {
            None
        };
        rt.block_on(async {
            assert!(
                !app.is_platform_task_cancelled(request(&worker))
                    .await?
                    .into_inner()
                    .applied
            );
            assert!(
                app.renew_platform_task(request(&worker))
                    .await?
                    .into_inner()
                    .applied
            );
            let mut stale = request(&worker);
            stale.get_mut().lease_token = id();
            assert!(!app.renew_platform_task(stale).await?.into_inner().applied);
            assert_eq!(
                app.renew_platform_task(request(&user))
                    .await
                    .unwrap_err()
                    .code(),
                tonic::Code::PermissionDenied
            );
            Ok::<_, Status>(())
        })?;
        drop(publishing);
        db.execute("DELETE FROM tokens WHERE id=?", [&worker.id])?;
        assert_eq!(
            rt.block_on(app.renew_platform_task(request(&worker)))
                .unwrap_err()
                .code(),
            tonic::Code::Unauthenticated
        );
        Ok(())
    }

    #[test]
    fn task_kind_is_strictly_platform_scoped() {
        assert!(valid_kind("repository.import"));
        assert!(valid_kind("maintenance.gc"));
        assert!(!valid_kind("RepositoryImport"));
        assert!(!valid_kind("repository import"));
        assert!(!valid_kind(""));
        assert!(!registered_kind("unknown"));
    }

    #[test]
    fn explicit_search_rebuild_is_marked_full() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute("INSERT INTO principals(name,kind) VALUES('alice','user')", [])?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: "alice".into(),
            admin: true,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 5,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let repo = Repository {
            id: "0123456789abcdef0123456789abcdef".into(),
            owner: "alice".into(),
            name: "demo".into(),
            branch: "main".into(),
            ..Default::default()
        };
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?)",
            params![repo.id, repo.owner, repo.name, encode(&repo)?],
        )?;
        let task = enqueue_search_index_rebuild(
            &c,
            &repo,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        )?;
        let payload: serde_json::Value = db.query_row(
            "SELECT payload FROM platform_tasks WHERE id=?",
            [&task],
            |row| Ok(decode(&row.get::<_, String>(0)?)?),
        )?;
        assert_eq!(payload["full"], true);
        Ok(())
    }

    #[test]
    fn metadata_index_refresh_requeues_a_succeeded_revision() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute("INSERT INTO principals(name,kind) VALUES('alice','user')", [])?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: "alice".into(),
            admin: true,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 5,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let repo = Repository {
            id: "0123456789abcdef0123456789abcdef".into(),
            owner: "alice".into(),
            name: "demo".into(),
            branch: "main".into(),
            ..Default::default()
        };
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES(?,?,?,?)",
            params![repo.id, repo.owner, repo.name, encode(&repo)?],
        )?;
        let key = "metadata:0123456789abcdef0123456789abcdef:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,request_key,state,attempts,created,updated,lease_until,available_at,error)
            VALUES(?,?,?,?,?,'succeeded',5,?,?,0,0,'')",
            params![
                "task-metadata",
                "alice",
                "search.index",
                "{}",
                key,
                now(),
                now()
            ],
        )?;
        enqueue_search_index_request(
            &c,
            &repo,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            key,
            true,
        )?;
        assert_eq!(
            db.query_row(
                "SELECT state,attempts FROM platform_tasks WHERE id='task-metadata'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            )?,
            ("queued".to_owned(), 0)
        );
        Ok(())
    }

    #[test]
    fn claim_renew_complete_and_recover_expired_lease() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated)
             VALUES(?,?,?,?,?,?,?,?)",
            params![
                "task-1",
                "alice",
                "maintenance.gc",
                "{}",
                "queued",
                0i64,
                now(),
                now()
            ],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: "alice".into(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let task = claim(&c, None)?.expect("queued task must be claimed");
        assert_eq!(task.id, "task-1");
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"task-1"],
                |r| r.get::<_, String>(0)
            )?,
            "running"
        );
        assert!(renew(&c, &task)?);
        assert!(complete(&c, &task)?);
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"task-1"],
                |r| r.get::<_, String>(0)
            )?,
            "succeeded"
        );

        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params!["task-2", "alice", "maintenance.gc", "{}", "running", 1i64, now(), now(), now() - 1, "old"],
        )?;
        let recovered = claim(&c, None)?.expect("expired task must be recovered");
        assert_eq!(recovered.id, "task-2");
        assert_eq!(recovered.attempts, 2);
        Ok(())
    }

    #[test]
    fn claim_kind_filter_keeps_domain_workers_separate() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        for (task_id, kind) in [("import", "repository.import"), ("gc", "maintenance.gc")] {
            db.execute(
                "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated)
                 VALUES(?,?,?,?,?,?,?,?)",
                params![task_id, "alice", kind, "{}", "queued", 0i64, now(), now()],
            )?;
        }
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let task = claim(&c, Some("maintenance.gc"))?.expect("maintenance task must be claimed");
        assert_eq!(task.kind, "maintenance.gc");
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"import"],
                |row| row.get::<_, String>(0)
            )?,
            "queued"
        );
        Ok(())
    }

    #[test]
    fn task_policy_limits_each_kind_independently() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        for (task_id, kind, state, token) in [
            ("import-running-1", "repository.import", "running", "one"),
            ("import-running-2", "repository.import", "running", "two"),
            ("gc-queued", "maintenance.gc", "queued", ""),
        ] {
            db.execute(
                "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
                 VALUES(?,?,?,?,?,?,?,?,?,?)",
                params![
                    task_id,
                    "alice",
                    kind,
                    "{}",
                    state,
                    if state == "running" { 1i64 } else { 0 },
                    now(),
                    now(),
                    if state == "running" { now() + 60 } else { 0 },
                    token
                ],
            )?;
        }
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        assert!(claim(&c, Some("repository.import"))?.is_none());
        assert_eq!(
            claim(&c, Some("maintenance.gc"))?
                .expect("gc policy has capacity")
                .kind,
            "maintenance.gc"
        );
        Ok(())
    }

    #[test]
    fn failure_backoff_and_fencing_protect_the_current_lease() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                "retry-task",
                "alice",
                "maintenance.gc",
                "{}",
                "running",
                1i64,
                now(),
                now(),
                now() + 60,
                "current"
            ],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let stale_task = ClaimedTask {
            id: "retry-task".into(),
            actor: String::new(),
            kind: "maintenance.gc".into(),
            payload: String::new(),
            attempts: 1,
            token: "stale".into(),
        };
        assert!(!complete(&c, &stale_task)?);
        let current = ClaimedTask {
            token: "current".into(),
            ..stale_task
        };
        assert!(fail(&c, &current, "temporary")?);
        let (state, available): (String, i64) = db.query_row(
            "SELECT state,available_at FROM platform_tasks WHERE id=?",
            [&"retry-task"],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(state, "queued");
        assert!(available > now());

        db.execute(
            "UPDATE platform_tasks SET state='running',attempts=5,lease_until=?,lease_token=? WHERE id=?",
            params![now() + 60, "final", "retry-task"],
        )?;
        let final_task = ClaimedTask {
            token: "final".into(),
            attempts: 5,
            ..current
        };
        assert!(fail(&c, &final_task, "permanent")?);
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"retry-task"],
                |row| row.get::<_, String>(0)
            )?,
            "failed"
        );
        Ok(())
    }

    #[test]
    fn cancellation_fences_old_worker_writeback() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                "cancel-task",
                "alice",
                "repository.import",
                "{}",
                "running",
                1i64,
                now(),
                now(),
                now() + 60,
                "old"
            ],
        )?;
        db.execute(
            "UPDATE platform_tasks SET state='cancelled',lease_until=0,lease_token='' WHERE id=?",
            [&"cancel-task"],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let old = ClaimedTask {
            id: "cancel-task".into(),
            actor: String::new(),
            kind: String::new(),
            payload: String::new(),
            attempts: 1,
            token: "old".into(),
        };
        assert!(cancelled(&c, &old)?);
        assert!(!complete(&c, &old)?);
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"cancel-task"],
                |row| row.get::<_, String>(0)
            )?,
            "cancelled"
        );
        Ok(())
    }

    #[test]
    fn expired_max_attempt_is_terminal_and_release_is_reusable() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                "expired-final",
                "alice",
                "maintenance.gc",
                "{}",
                "running",
                registered_policy("maintenance.gc")?.max_attempts,
                now(),
                now(),
                now() - 1,
                "expired"
            ],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        assert!(claim(&c, Some("maintenance.gc"))?.is_none());
        let (state, attempts): (String, i64) = db.query_row(
            "SELECT state,attempts FROM platform_tasks WHERE id=?",
            [&"expired-final"],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(state, "failed");
        assert_eq!(attempts, registered_policy("maintenance.gc")?.max_attempts);

        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                "release-me",
                "alice",
                "repository.import",
                "{}",
                "queued",
                0i64,
                now(),
                now(),
                0i64,
                ""
            ],
        )?;
        let task = claim(&c, Some("repository.import"))?.expect("import task must be claimed");
        assert_eq!(task.attempts, 1);
        assert!(
            release_platform_task(
                &c,
                PlatformTaskLease {
                    id: task.id.clone(),
                    lease_token: task.token.clone(),
                }
            )?
            .applied
        );
        let (state, attempts): (String, i64) = db.query_row(
            "SELECT state,attempts FROM platform_tasks WHERE id=?",
            [&"release-me"],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(state, "queued");
        assert_eq!(attempts, 0);
        Ok(())
    }

    #[test]
    fn maintenance_submission_requires_instance_admin() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: "alice".into(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
        token_expires: 0,
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            mail_queued: Cell::new(false),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let error = submit_platform_task(
            &c,
            PlatformTaskSubmit {
                kind: "maintenance.gc".into(),
                payload: "{}".into(),
                request_key: String::new(),
                task_id: String::new(),
            },
        )
        .expect_err("ordinary users cannot enqueue maintenance");
        assert!(
            error
                .downcast_ref::<Status>()
                .is_some_and(|s| s.code() == tonic::Code::PermissionDenied)
        );
        Ok(())
    }
