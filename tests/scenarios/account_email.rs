// [INPUT]: 独立回环实例、密码和邀请账号、真实 Git 作者与提交者
// [OUTPUT]: PostgreSQL 迁移与常规事务的超时边界、升级到格式 36 后的旧账号邮箱回填、邮箱约束、事务回滚、私有设置、密码登录与两步登录的共享限频、历史提交动态关联和禁用回归
// [POS]: SQLite 与 PostgreSQL 共用的账号身份场景，不写入现有实例
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn credentials(login: &str, email: &str) -> PasswordCredentials {
    PasswordCredentials {
        login: login.into(),
        email: email.into(),
        password: "test-only password".into(),
    }
}

fn address(value: &str) -> AccountEmail {
    AccountEmail {
        email: value.into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn both_password_entrypoints_share_one_account_budget() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    c.register(credentials("shared", "shared@example.org"))
        .await
        .unwrap();
    for _ in 0..5 {
        let mut attempt = credentials("SHARED@example.org", "");
        attempt.password = "wrong password".into();
        assert_eq!(
            c.begin_password_login(attempt).await.unwrap_err().code(),
            Code::Unauthenticated
        );
        c.password_login(credentials("shared", "")).await.unwrap();
    }
    assert_eq!(
        c.begin_password_login(credentials("SHARED", ""))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    assert_eq!(
        c.password_login(credentials("shared@example.org", ""))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
}

#[tokio::test]
async fn upgrade_v28_preserves_credentials_and_assigns_stable_placeholders() {
    let root = tempfile::tempdir().unwrap();
    let (server, mut c) = start(root.path()).await;
    let alice = activate(&mut c).await;
    let token = c
        .register(credentials("legacy", "before@example.test"))
        .await
        .unwrap()
        .into_inner()
        .token;
    drop(c);
    drop(server);
    let mut revert = String::from(
        "DROP TABLE account_emails; DROP TABLE registration_settings; DROP TABLE two_factor_methods; DROP TABLE two_factor_recovery_codes; DROP TABLE two_factor_challenges; DROP TABLE account_email_deliveries; DROP TABLE account_email_actions; DROP INDEX site_token_expiry; DROP TABLE site_user_tokens; DROP TABLE site_project_members; DROP TABLE site_projects; DROP TABLE site_accounts; DROP TABLE site_user_mappings; DROP TABLE site_integrations; DROP TABLE issue_attachments; DELETE FROM schema_migrations WHERE version>=29;",
    );
    if root.path().join("postgres.id").exists() {
        // 迁移提交后，同一连接会尝试插入管理员初始化标记。两次写入分别核对时限，无需等待超时。
        revert.push_str(
            "ALTER TABLE schema_migrations ADD CONSTRAINT migration_timeouts CHECK (
                version <> 35 OR (current_setting('statement_timeout')::interval = interval '15 minutes'
                    AND current_setting('lock_timeout')::interval = interval '5 seconds')
             ) NOT VALID;
             ALTER TABLE settings ADD CONSTRAINT normal_timeouts CHECK (
                key <> 'password_admin_initialized' OR (current_setting('statement_timeout')::interval = interval '60 seconds'
                    AND current_setting('lock_timeout')::interval = interval '5 seconds')
             ) NOT VALID;",
        );
    }
    prepare_legacy_volume(root.path(), 28, &revert).await;

    let (server, mut c) = start(root.path()).await;
    let assigned = call!(c, &token, get_account_email, Empty {});
    let other = call!(c, &alice, get_account_email, Empty {});
    assert!(assigned.placeholder && other.placeholder);
    assert_ne!(assigned.email, other.email);
    assert!(assigned.email.ends_with("@users.invalid"));
    for id in ["legacy", &assigned.email] {
        let logged_in = c
            .password_login(credentials(id, ""))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(
            call!(c, &logged_in.token, profile, User::default()).login,
            "legacy"
        );
    }
    let updated = call!(c, &token, update_account_email, address("git@example.test"));
    assert_eq!(updated, address("git@example.test"));
    drop(c);
    drop(server);

    let (_server, mut c) = start(root.path()).await;
    assert_eq!(call!(c, &alice, get_account_email, Empty {}), other);
    assert_eq!(call!(c, &token, get_account_email, Empty {}), updated);
    assert_eq!(
        c.password_login(credentials(&assigned.email, ""))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    c.password_login(credentials(&updated.email, ""))
        .await
        .unwrap();
}

#[tokio::test]
async fn unique_email_and_credentials() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let signup = Signup {
        login: "alice".into(),
        secret: SECRET.into(),
        email: String::new(),
    };
    assert_eq!(
        c.activate(signup).await.unwrap_err().code(),
        Code::InvalidArgument
    );
    let alice = activate(&mut c).await;
    let invite = call!(
        c,
        &alice,
        invite,
        Login {
            login: "guest".into()
        }
    );
    let mut accept = Signup {
        login: invite.id,
        secret: invite.token,
        email: String::new(),
    };
    assert_eq!(
        c.accept_invite(accept.clone()).await.unwrap_err().code(),
        Code::InvalidArgument
    );
    accept.email = "ALICE@example.com".into();
    assert_eq!(
        c.accept_invite(accept.clone()).await.unwrap_err().code(),
        Code::AlreadyExists
    );
    accept.email = "guest@example.test".into();
    c.accept_invite(accept).await.unwrap();
    for email in ["", "a@users.invalid", "broken"] {
        assert_eq!(
            c.register(credentials("writer", email))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    let mut second = c.clone();
    let (a, b) = tokio::join!(
        c.register(credentials("writer", " dev+git@EXAMPLE.org ")),
        second.register(credentials("other", "Dev+git@example.org"))
    );
    let (login, winner, loser) = if a.is_ok() {
        ("writer", a, b)
    } else {
        ("other", b, a)
    };
    assert_eq!(loser.unwrap_err().code(), Code::AlreadyExists);
    let token = winner.unwrap().into_inner().token;
    assert_eq!(
        call!(c, &token, get_account_email, Empty {}),
        address("dev+git@example.org")
    );
    let scoped = call!(
        c,
        &token,
        mint_token,
        TokenSpec {
            role: 1,
            ..Default::default()
        }
    );
    assert_eq!(
        c.get_account_email(req(&scoped.token, Empty {}))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.update_account_email(req(&scoped.token, address("bad@example.com")))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.update_account_email(req(&token, address("ALICE@EXAMPLE.COM")))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    for id in [login, "DEV+git@EXAMPLE.ORG"] {
        let auth = c
            .password_login(credentials(id, ""))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(call!(c, &auth.token, profile, User::default()).login, login);
    }
    let updated = call!(
        c,
        &token,
        update_account_email,
        address(" New@Example.org ")
    );
    assert_eq!(updated, address("new@example.org"));
    assert_eq!(
        c.password_login(credentials("dev+git@example.org", ""))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    c.password_login(credentials("new@example.org", ""))
        .await
        .unwrap();
    call!(
        c,
        &alice,
        set_disabled,
        User {
            login: login.into(),
            disabled: true,
            ..Default::default()
        }
    );
    assert_eq!(
        c.password_login(credentials("new@example.org", ""))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
}

#[tokio::test]
async fn git_author_is_resolved_from_current_email() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (server, mut c) = start(&root.join("data")).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "authors".into(),
            ..Default::default()
        }
    );
    let g = |args: &[&str]| git(root, &server.1, &alice, args, true);
    g(&["init", "-b", "main", "src"]);
    g(&[
        "-C",
        "src",
        "commit",
        "--allow-empty",
        "--author=alice <other@example.test>",
        "-m",
        "unmatched",
    ]);
    g(&[
        "-C",
        "src",
        "commit",
        "--allow-empty",
        "--author=Alias <BOB@EXAMPLE.COM>",
        "-m",
        "matched",
    ]);
    let oid = g(&["-C", "src", "rev-parse", "HEAD"]);
    g(&[
        "-C",
        "src",
        "push",
        &format!("opengit://{}/alice/authors", server.1),
        "main",
    ]);
    let query = |action: &str| CodeQuery {
        repo: repo.id.clone(),
        action: action.into(),
        revision: oid.clone(),
        ..Default::default()
    };
    for action in ["commit", "log"] {
        let result = call!(c, &alice, read_code, query(action));
        assert_eq!(result.author_logins.len(), 1);
        assert_eq!(result.author_logins[&oid], "bob");
        let data = String::from_utf8(result.data).unwrap();
        assert!(data.contains("Alias"));
        assert!(!data.contains('@'));
    }
    let comparison = call!(
        c,
        &alice,
        compare_versions,
        VersionComparisonQuery {
            repo: repo.id.clone(),
            head: oid.clone(),
            ..Default::default()
        }
    );
    assert_eq!(comparison.commits.len(), 2);
    assert_eq!(comparison.commits[0].author_login, "bob");
    assert!(comparison.commits[1].author_login.is_empty());
    call!(c, &bob, update_account_email, address("new@example.com"));
    assert!(
        call!(c, &alice, read_code, query("commit"))
            .author_logins
            .is_empty()
    );
    call!(c, &bob, update_account_email, address("bob@example.com"));
    call!(
        c,
        &alice,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    assert!(
        call!(c, &alice, read_code, query("log"))
            .author_logins
            .is_empty()
    );
}
