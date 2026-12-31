// [INPUT]: 临时数据库、独立进程与真实 Git 客户端
// [OUTPUT]: 从格式 5 和 7 升级至格式 36，验证账号邮箱回填、历史片段清理、迁移失败重试、运行中卷标记与部署隔离
// [POS]: 与发布和协议测试共享回环客户端
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn maintenance(root: &Path, action: &str) -> bool {
    Command::new(SERVER)
        .env("OPENGIT_DATA", root)
        .arg(action)
        .output()
        .unwrap()
        .status
        .success()
}

#[test]
fn upgrade_v1_preserves_rows_and_detects_tampering() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
    db.execute_batch(include_str!("../../crates/core/src/schema.sql"))
        .unwrap();
    db.execute_batch("INSERT INTO settings VALUES('epoch','same')")
        .unwrap();
    for dir in ["repos", "pending", "blobs", "tmp"] {
        fs::create_dir(root.join(dir)).unwrap();
    }
    for _ in 0..2 {
        assert!(maintenance(root, "migrate"));
    }
    assert_eq!(
        db.query_row("SELECT value FROM settings WHERE key='epoch'", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "same"
    );
    assert!(
        db.execute(
            "UPDATE schema_migrations SET checksum='tampered' WHERE version=2",
            []
        )
        .unwrap()
            > 0
    );
    assert!(!maintenance(root, "migrate"));
}

#[tokio::test]
async fn upgrade_v5_rolls_back_and_retries() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let alice = activate(&mut c).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "existing".into(),
            readme: true,
            ..Default::default()
        }
    );
    drop(c);
    drop(server);
    {
        // 保留真实用户、仓库和已发布脚本的校验记录，还原 1.2.0 的格式 5。
        let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
        let remove_new =
            "DROP TABLE account_emails; DROP TABLE registration_settings; DROP TABLE two_factor_methods; DROP TABLE two_factor_recovery_codes; DROP TABLE two_factor_challenges; DROP TABLE account_email_deliveries; DROP TABLE account_email_actions; DROP INDEX site_token_expiry; DROP TABLE site_user_tokens; DROP TABLE site_project_members; DROP TABLE site_projects; DROP TABLE site_accounts; DROP TABLE site_user_mappings; DROP TABLE site_integrations; DROP TABLE issue_attachments; DROP TABLE search_symbols; DROP TABLE search_documents; DROP TABLE search_index_revisions; DROP TABLE home_layout_preferences; DROP TABLE pinned_repositories; DROP TABLE user_profiles; DROP TABLE org_notification_settings; DROP TABLE mail_deliveries; DROP TABLE email_preferences; DROP TABLE mail_settings; DROP TABLE user_avatars; DROP INDEX inbox_event_login; DROP TABLE platform_tasks; DROP TABLE path_rules; DROP TABLE webhook_deliveries; DROP TABLE webhooks; DROP TABLE user_preferences; DROP TABLE organization_profiles; DROP TABLE passwords; DROP TABLE merge_queue_backoff; DROP TABLE history_mappings;
            DROP TABLE IF EXISTS snippet_versions;
            DROP TABLE IF EXISTS snippets; DROP TABLE wiki_revisions; DROP TABLE forum_replies;
            DROP TABLE forum_topics; DROP TABLE forum_categories;";
        db.execute_batch(remove_new).unwrap();
        db.execute_batch(
            "DROP TABLE project_items; DROP TABLE project_iterations;
            DROP TABLE project_columns; DROP TABLE projects; DROP TABLE saved_searches;
            DELETE FROM schema_migrations WHERE version>5; PRAGMA user_version=5;
            CREATE TABLE saved_searches(conflict TEXT);",
        )
        .unwrap();
        assert!(!maintenance(root, "migrate"));
        let scalar = |sql| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(scalar("PRAGMA user_version"), 5);
        assert_eq!(scalar("SELECT count(*) FROM schema_migrations"), 5);
        assert_eq!(
            scalar("SELECT count(*) FROM sqlite_master WHERE name='projects'"),
            0
        );
        db.execute_batch("DROP TABLE saved_searches").unwrap();
        assert!(maintenance(root, "migrate"));
        db.execute_batch(remove_new).unwrap();
        db.execute_batch(
            "DELETE FROM schema_migrations WHERE version>7; PRAGMA user_version=7;
            CREATE TABLE history_mappings(conflict TEXT);",
        )
        .unwrap();
        assert!(!maintenance(root, "migrate"));
        assert_eq!(scalar("PRAGMA user_version"), 7);
        assert_eq!(scalar("SELECT count(*) FROM schema_migrations"), 7);
        assert_eq!(
            scalar("SELECT count(*) FROM sqlite_master WHERE name='forum_topics'"),
            0
        );
        db.execute_batch("DROP TABLE history_mappings").unwrap();
        for _ in 0..2 {
            assert!(maintenance(root, "migrate"));
            assert_eq!(scalar("PRAGMA user_version"), 36);
            assert_eq!(scalar("SELECT count(*) FROM schema_migrations"), 36);
        }
    }
    let (_server, mut c) = start(root).await;
    assert!(call!(c, &alice, get_account_email, Empty {}).placeholder);
    let existing = call!(
        c,
        &alice,
        get_repository,
        Repo {
            repo: repo.id.clone()
        }
    );
    assert_eq!(existing.name, repo.name);
    let health = c.health(Empty {}).await.unwrap().into_inner();
    assert!(health.import_empty_guard);
    assert_eq!(health.schema_version, 36);
    let board = call!(
        c,
        &alice,
        create_project,
        NewProject {
            name: "release".into(),
            ..Default::default()
        }
    );
    assert_eq!(board.owner, "alice");
    let q = call!(
        c,
        &alice,
        save_search,
        SavedSearch {
            name: "readme".into(),
            search: Some(CodeSearch {
                repos: vec![repo.id],
                query: "existing".into(),
                ..Default::default()
            }),
            ..Default::default()
        }
    );
    assert_eq!(q.version, 1);
}

#[tokio::test]
async fn reject_lost_refs_and_mismatched_release() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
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
    let dir = root.join("repos").join(&repo);
    let first = git(&dir, "", "", &["rev-parse", "HEAD"], true);
    call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/tags/v1".into(),
            target: first.clone(),
            ..Default::default()
        }
    );
    let next = call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: repo.clone(),
            path: "a".into(),
            message: "new".into(),
            branch: "main".into(),
            expected: first,
            ..Default::default()
        }
    )
    .oid;
    let mut rel = Release {
        repo,
        tag: "v1".into(),
        target: next,
        ..Default::default()
    };
    assert!(c.create_release(req(&a, rel.clone())).await.is_err());
    rel.target.clear();
    call!(c, &a, create_release, rel);
    drop(server);
    assert!(maintenance(root, "verify"));
    for name in ["refs/tags/v1", "refs/heads/main"] {
        let file = dir.join(name);
        let original = fs::read(&file).unwrap();
        fs::remove_file(&file).unwrap();
        assert!(!maintenance(root, "verify"), "missing {name}");
        fs::write(file, original).unwrap();
    }
}

#[tokio::test]
async fn empty_default_and_mr_history() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let a = activate(&mut c).await;
    call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            branch: "trunk".into(),
            ..Default::default()
        }
    );
    let host = &server.1;
    let g = |args: &[&str]| git(root, host, &a, args, true);
    g(&["clone", &format!("opengit://{host}/alice/demo"), "dst"]);
    assert_eq!(g(&["-C", "dst", "branch", "--show-current"]), "trunk");
    let repo = "alice/demo".to_string();
    let add = |branch: &str, path: &str, expected: String| FileChange {
        repo: repo.clone(),
        branch: branch.into(),
        path: path.into(),
        message: path.into(),
        content: b"text".to_vec(),
        expected,
        ..Default::default()
    };
    let oid = call!(c, &a, commit_file, add("trunk", "init", String::new())).oid;
    call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/work".into(),
            target: oid.clone(),
            ..Default::default()
        }
    );
    let head = call!(c, &a, commit_file, add("work", "feature", oid.clone())).oid;
    let key = ItemKey {
        repo: repo.clone(),
        number: 1,
    };
    call!(
        c,
        &a,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            head: "work".into(),
            base: "trunk".into(),
            title: "test".into(),
            ..Default::default()
        }
    );
    let base = call!(c, &a, commit_file, add("trunk", "unrelated", oid)).oid;
    let diff = || {
        let output = Command::new(env!("CARGO_BIN_EXE_og"))
            .env("OPENGIT_HOST", host)
            .env("OPENGIT_TOKEN", &a)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["mr", "diff", "1", "-R", "alice/demo"])
            .output()
            .unwrap();
        assert!(output.status.success(), "{:?}", output.stderr);
        String::from_utf8(output.stdout).unwrap()
    };
    let patch = diff();
    assert!(
        patch.contains("feature") && !patch.contains("unrelated"),
        "{patch}"
    );
    assert!(call!(c, &a, merge_status, key).reasons.is_empty());
    call!(
        c,
        &a,
        merge,
        MergeSpec {
            number: 1,
            repo: repo.clone(),
            head: head.clone(),
            base,
            squash: true
        }
    );
    call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo,
            name: "refs/heads/work".into(),
            expected: head,
            ..Default::default()
        }
    );
    assert_eq!(diff(), patch);
}

#[test]
fn failed_upgrade_can_be_retried_without_losing_data() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
    db.execute_batch(include_str!("../../crates/core/src/schema.sql"))
        .unwrap();
    db.execute_batch("INSERT INTO principals(name,kind) VALUES('old','user'); CREATE TABLE ref_rules(obstacle TEXT)").unwrap();
    assert!(!maintenance(root, "migrate"));
    let version = || {
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    assert_eq!(version(), 1);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM sqlite_master WHERE name IN ('schema_migrations','lfs_objects')",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TABLE ref_rules").unwrap();
    assert!(maintenance(root, "migrate"));
    assert!(version() > 1);
    assert_eq!(
        db.query_row("SELECT name FROM principals", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "old"
    );
    db.execute_batch("PRAGMA user_version=9999").unwrap();
    assert!(!maintenance(root, "migrate"));
    assert_eq!(version(), 9999);
}

#[tokio::test]
async fn data_directory_is_portable_and_bound_to_engine() {
    let tmp = tempfile::tempdir().unwrap();
    let original = tmp.path().join("initial");
    let moved = tmp.path().join("moved");
    let (server, mut c) = start(&original).await;
    let token = activate(&mut c).await;
    let repo = call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "portable".into(),
            readme: true,
            ..Default::default()
        }
    );
    let health = c.health(Empty {}).await.unwrap().into_inner();
    let pg = env::var("OPENGIT_DATABASE").as_deref() == Ok("postgres");
    assert_eq!(health.database, if pg { "postgres" } else { "sqlite" });
    assert!(health.schema_version >= 5);
    assert_eq!(original.join("meta.db").is_file(), !pg);
    assert_eq!(original.join("postgres.id").is_file(), pg);
    if pg {
        let marker = original.join("postgres.id");
        let contents = fs::read(&marker).unwrap();
        fs::remove_file(&marker).unwrap();
        assert!(c.health(Empty {}).await.is_err());
        fs::write(&marker, b"wrong volume").unwrap();
        assert!(c.health(Empty {}).await.is_err());
        fs::write(&marker, contents).unwrap();
        assert!(c.health(Empty {}).await.unwrap().into_inner().ready);
    }
    drop(server);
    fs::rename(original, &moved).unwrap();
    if pg {
        let marker = moved.join("postgres.id");
        let contents = fs::read(&marker).unwrap();
        fs::write(&marker, b"wrong volume").unwrap();
        assert!(!maintenance(&moved, "verify"));
        fs::write(marker, contents).unwrap();
    }
    let mut wrong = Command::new(SERVER);
    wrong
        .env("OPENGIT_DATABASE", if pg { "sqlite" } else { "postgres" })
        .env_remove("OPENGIT_DATABASE_URL")
        .env("OPENGIT_DATA", &moved)
        .arg("verify");
    if !pg {
        wrong.env(
            "OPENGIT_DATABASE_URL",
            "host=/absent dbname=opengit sslmode=disable",
        );
    }
    assert!(!wrong.output().unwrap().status.success());
    assert!(maintenance(&moved, "verify"));
    let (_server, mut c) = start(&moved).await;
    let code = call!(
        c,
        &token,
        read_code,
        CodeQuery {
            repo: repo.id,
            action: "file".into(),
            path: "README.md".into(),
            ..Default::default()
        }
    );
    assert!(String::from_utf8(code.data).unwrap().contains("portable"));
}

#[tokio::test]
async fn fork_snapshot_batch_and_ref_recovery() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "origin".into(),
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
    call!(c, &a, set_collaborator, grant(1));
    let fork = call!(
        c,
        &b,
        fork_repository,
        ForkSpec {
            repo: r.id.clone(),
            ..Default::default()
        }
    );
    let dir = root.join("repos").join(&r.id);
    let base = git(&dir, "", "", &["rev-parse", "HEAD"], true);
    let file = |path: &str| FileChange {
        repo: fork.id.clone(),
        branch: "main".into(),
        expected: base.clone(),
        path: path.into(),
        content: b"hello".to_vec(),
        message: "two paths".into(),
        ..Default::default()
    };
    let head = call!(
        c,
        &b,
        commit_files,
        FileBatch {
            files: vec![file("foo"), file("dir/bar")]
        }
    )
    .oid;
    let mr = call!(
        c,
        &b,
        cross_merge,
        CrossSpec {
            source: fork.id.clone(),
            item: Some(NewItem {
                repo: r.id.clone(),
                title: "contribute".into(),
                head: "main".into(),
                base: "main".into(),
                ..Default::default()
            })
        }
    );
    call!(c, &a, set_collaborator, grant(0));
    assert!(
        c.get_repository(req(&b, Repo { repo: fork.id }))
            .await
            .is_err()
    );
    let spec = MergeSpec {
        repo: r.id.clone(),
        head: head.clone(),
        base,
        number: mr.number,
        squash: false,
    };
    let merged = call!(
        c,
        &a,
        merge_with,
        MergePlan {
            spec: Some(spec),
            method: "ff".into(),
            enqueue: false
        }
    );
    assert_eq!(merged.merged_oid, head);
    for file in ["foo", "dir/bar"] {
        assert_eq!(
            git(&dir, "", "", &["show", &format!("HEAD:{file}")], true),
            "hello"
        );
    }
    let action = |revert, expected| CommitAction {
        repo: r.id.clone(),
        branch: "main".into(),
        expected,
        oid: head.clone(),
        revert,
        mainline: 0,
    };
    let revert = call!(c, &a, apply_commit, action(true, head.clone())).oid;
    let picked = call!(c, &a, apply_commit, action(false, revert)).oid;
    let change = |target: String, expected: String| RefChange {
        repo: r.id.clone(),
        name: "refs/heads/saved".into(),
        target,
        expected,
    };
    call!(c, &a, change_ref, change(picked.clone(), String::new()));
    call!(c, &a, change_ref, change(String::new(), picked.clone()));
    let repo = Repo { repo: r.id.clone() };
    assert_eq!(
        call!(c, &a, list_deleted_refs, repo.clone()).refs[0].oid,
        picked
    );
    drop(server);
    assert!(maintenance(root, "gc"));
    let (_server, mut c) = start(root).await;
    call!(c, &a, restore_ref, change(picked.clone(), String::new()));
    assert!(
        c.restore_ref(req(&a, change(picked, String::new())))
            .await
            .is_err()
    );
    call!(c, &a, verify_repository, repo);
}

#[tokio::test]
async fn upgrade_v13_preserves_accounts_and_retries_language_table_conflict() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c, _) = spawn_server(root, {
        let mut command = Command::new(SERVER);
        command
            .env("OPENGIT_DATABASE", "sqlite")
            .env_remove("OPENGIT_DATABASE_URL")
            .env_remove("OPENGIT_DATABASE_URL_FILE");
        command
    })
    .await;
    let alice = activate(&mut c).await;
    call!(
        c,
        &alice,
        profile,
        User {
            display: "Existing account".into(),
            ..Default::default()
        }
    );
    drop(c);
    drop(server);
    let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
    db.execute_batch(
        "DROP TABLE account_emails; DROP TABLE registration_settings; DROP TABLE two_factor_methods; DROP TABLE two_factor_recovery_codes; DROP TABLE two_factor_challenges; DROP TABLE account_email_deliveries; DROP TABLE account_email_actions; DROP INDEX site_token_expiry; DROP TABLE site_user_tokens; DROP TABLE site_project_members; DROP TABLE site_projects; DROP TABLE site_accounts; DROP TABLE site_user_mappings; DROP TABLE site_integrations; DROP TABLE issue_attachments; DROP TABLE search_symbols; DROP TABLE search_documents; DROP TABLE search_index_revisions; DROP TABLE home_layout_preferences; DROP TABLE pinned_repositories; DROP TABLE user_profiles; DROP TABLE org_notification_settings; DROP TABLE mail_deliveries; DROP TABLE email_preferences; DROP TABLE mail_settings; DROP TABLE user_avatars; DROP INDEX inbox_event_login; DROP TABLE platform_tasks; DROP TABLE path_rules; DROP TABLE webhook_deliveries; DROP TABLE webhooks; DROP TABLE user_preferences; DROP TABLE organization_profiles;
         DELETE FROM schema_migrations WHERE version>=14;
         PRAGMA user_version=13;
         CREATE TABLE user_preferences(conflict TEXT);",
    )
    .unwrap();
    let migrate = || {
        Command::new(SERVER)
            .env("OPENGIT_DATA", root)
            .env("OPENGIT_DATABASE", "sqlite")
            .env_remove("OPENGIT_DATABASE_URL")
            .env_remove("OPENGIT_DATABASE_URL_FILE")
            .arg("migrate")
            .output()
            .unwrap()
            .status
            .success()
    };
    assert!(!migrate());
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        13
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM schema_migrations", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        13
    );
    db.execute_batch("DROP TABLE user_preferences").unwrap();
    assert!(migrate());
    assert!(migrate());
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        36
    );
    let (_server, mut c, _) = spawn_server(root, {
        let mut command = Command::new(SERVER);
        command
            .env("OPENGIT_DATABASE", "sqlite")
            .env_remove("OPENGIT_DATABASE_URL")
            .env_remove("OPENGIT_DATABASE_URL_FILE");
        command
    })
    .await;
    assert_eq!(
        call!(c, &alice, profile, User::default()).display,
        "Existing account"
    );
    assert_eq!(
        call!(c, &alice, get_user_preferences, Empty {}).language,
        "auto"
    );
}
