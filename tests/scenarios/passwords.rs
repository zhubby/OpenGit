// [INPUT]: 真实服务进程、临时数据库和账号密码 gRPC 客户端
// [OUTPUT]: 当前令牌身份、初始管理员、邮箱注册和登录、改密撤权、限流、重启和备份恢复回归
// [POS]: 仅使用测试自建数据目录与回环地址，不修改部署环境
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn credentials(login: &str, password: &str) -> PasswordCredentials {
    PasswordCredentials {
        login: login.into(),
        password: password.into(),
        email: String::new(),
    }
}

fn registration(login: &str, password: &str) -> PasswordCredentials {
    PasswordCredentials {
        email: format!("{login}@example.com"),
        ..credentials(login, password)
    }
}

fn change(current: &str, password: &str) -> PasswordChange {
    PasswordChange {
        current_password: current.into(),
        password: password.into(),
    }
}

async fn login(c: &mut Client, user: &str, password: &str) -> String {
    c.password_login(credentials(user, password))
        .await
        .unwrap()
        .into_inner()
        .token
}

async fn profile(c: &mut Client, token: &str) -> User {
    call!(c, token, profile, User::default())
}

fn sqlite_command() -> Command {
    let mut command = Command::new(SERVER);
    command
        .env("OPENGIT_DATABASE", "sqlite")
        .env_remove("OPENGIT_DATABASE_URL")
        .env_remove("OPENGIT_DATABASE_URL_FILE");
    command
}

async fn start_without_bootstrap(root: &Path) -> (Server, Client) {
    let mut child = sqlite_command()
        .env("PATH", "")
        .env("OPENGIT_DATA", root)
        .env("OPENGIT_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_VERIFY_INTERVAL_SECONDS", "0")
        .env("OPENGIT_GC_INTERVAL_SECONDS", "0")
        .env_remove("OPENGIT_BOOTSTRAP")
        .env_remove("OPENGIT_BOOTSTRAP_FILE")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let host = line.split_whitespace().nth(1).unwrap().to_owned();
    let client = Client::connect(format!("http://{host}")).await.unwrap();
    (Server(child, host), client)
}

#[tokio::test]
async fn initial_admin_starts_without_bootstrap_and_uses_salted_hashes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start_without_bootstrap(root).await;
    let admin = login(&mut c, "opengit", "opengit").await;
    assert!(profile(&mut c, &admin).await.admin);
    for user in ["salt-a", "salt-b"] {
        c.register(registration(user, "identical secure password"))
            .await
            .unwrap();
    }
    drop(c);
    drop(server);
    let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
    let values = |user| {
        db.query_row(
            "SELECT salt,digest,rounds FROM passwords WHERE login=?",
            [user],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .unwrap()
    };
    let first = values("salt-a");
    let second = values("salt-b");
    assert_ne!(first.0, second.0);
    assert_ne!(first.1, second.1);
    assert_eq!(first.0.len(), 32);
    assert_eq!(first.1.len(), 64);
    assert_eq!(first.2, 600_000);
    assert_eq!(second.2, 600_000);
    assert!(!first.0.contains("identical secure password"));
    assert!(!first.1.contains("identical secure password"));
}

#[tokio::test]
async fn upgrade_keeps_existing_opengit_user_and_does_not_recreate_it() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
    db.execute_batch(include_str!("../../crates/core/src/schema.sql"))
        .unwrap();
    db.execute_batch(
        "INSERT INTO settings VALUES('epoch','upgrade-password-test');
        INSERT INTO principals(name,kind,admin) VALUES('opengit','user',0);",
    )
    .unwrap();
    // 沿用已发布的迁移入口，初始管理员仅由应用启动初始化。
    assert!(
        sqlite_command()
            .env("OPENGIT_DATA", root)
            .arg("migrate")
            .status()
            .unwrap()
            .success()
    );
    let (server, mut c, _) = spawn_server(root, sqlite_command()).await;
    assert_eq!(
        c.password_login(credentials("opengit", "opengit"))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    drop(c);
    drop(server);
    assert!(
        !db.query_row(
            "SELECT admin FROM principals WHERE name='opengit'",
            [],
            |r| r.get::<_, bool>(0),
        )
        .unwrap()
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM passwords", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.execute("DELETE FROM principals WHERE name='opengit'", [])
        .unwrap();
    let (server, mut c, _) = spawn_server(root, sqlite_command()).await;
    assert_eq!(
        c.password_login(credentials("opengit", "opengit"))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    drop(c);
    drop(server);
    assert_eq!(
        db.query_row("SELECT count(*) FROM principals", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn initial_admin_and_public_registration() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let admin = login(&mut c, "OpenGit", "opengit").await;
    let user = profile(&mut c, &admin).await;
    assert_eq!(user.login, "opengit");
    assert!(user.admin && !user.disabled);
    let registered = c
        .register(registration("New-User", "correct horse battery staple"))
        .await
        .unwrap()
        .into_inner();
    assert!(!registered.token.is_empty());
    let user = profile(&mut c, &registered.token).await;
    assert_eq!(user.login, "new-user");
    assert!(!user.admin && !user.disabled);
    assert_eq!(
        c.invite(req(
            &registered.token,
            Login {
                login: "unauthorized-invitation".into(),
            },
        ))
        .await
        .unwrap_err()
        .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.register(registration("NEW-USER", "different secure password"))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    for (user, password) in [
        ("bad/name", "valid password".to_owned()),
        ("too-short", "1234567".to_owned()),
        ("too-long", "a".repeat(257)),
        ("too-many-bytes", "密".repeat(86)),
    ] {
        assert_eq!(
            c.register(registration(user, &password))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument,
        );
    }
    for (user, password) in [("min-bytes", "a".repeat(8)), ("max-bytes", "a".repeat(256))] {
        c.register(registration(user, &password)).await.unwrap();
    }
    let token = login(&mut c, "NEW-USER", "correct horse battery staple").await;
    assert!(!profile(&mut c, &token).await.admin);
    for (user, password) in [
        ("new-user", "wrong password"),
        ("missing-user", "wrong password"),
        ("bad/name", "wrong password"),
        ("new-user", ""),
    ] {
        let error = c
            .password_login(credentials(user, password))
            .await
            .unwrap_err();
        assert_eq!(error.code(), Code::Unauthenticated);
        if !password.is_empty() {
            assert!(!error.message().contains(password));
        }
    }
    assert_eq!(
        c.password_login(credentials("new-user", &"a".repeat(257)))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    // 旧激活和邀请令牌仍可创建账号，公开注册不会消耗 bootstrap。
    let legacy_admin = activate(&mut c).await;
    let invited = invite(&mut c, &legacy_admin).await;
    assert_eq!(profile(&mut c, &invited).await.login, "bob");
    assert!(profile(&mut c, &legacy_admin).await.admin);
}

#[tokio::test]
async fn registration_policy_controls_public_registration() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let admin = login(&mut c, "opengit", "opengit").await;
    let policy = call!(c, &admin, get_registration_policy, Empty::default());
    assert_eq!(policy.mode, "open");
    assert!(!policy.require_email_verify);

    let closed = call!(
        c,
        &admin,
        update_registration_policy,
        RegistrationPolicy {
            mode: "closed".into(),
            version: policy.version,
            ..Default::default()
        }
    );
    assert_eq!(closed.mode, "closed");
    assert!(
        c.register(registration("closed-user", "valid password"))
            .await
            .unwrap_err()
            .code()
            == Code::FailedPrecondition
    );

    let invite_only = call!(
        c,
        &admin,
        update_registration_policy,
        RegistrationPolicy {
            mode: "invite_only".into(),
            version: closed.version,
            ..Default::default()
        }
    );
    assert_eq!(invite_only.mode, "invite_only");
    assert_eq!(
        c.register(registration("invite-user", "valid password"))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let invited = invite(&mut c, &admin).await;
    assert_eq!(profile(&mut c, &invited).await.login, "bob");

    let open = call!(
        c,
        &admin,
        update_registration_policy,
        RegistrationPolicy {
            mode: "open".into(),
            version: invite_only.version,
            ..Default::default()
        }
    );
    assert_eq!(open.mode, "open");
    c.register(registration("open-user", "valid password"))
        .await
        .unwrap();
    assert_eq!(
        c.update_registration_policy(req(
            &invited,
            RegistrationPolicy {
                mode: "closed".into(),
                version: open.version,
                ..Default::default()
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::PermissionDenied
    );
}

#[tokio::test]
async fn expired_token_identity_reports_status_without_restoring_access() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let owner = activate(&mut c).await;
    let token = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            role: 5,
            ttl: 1,
            ..Default::default()
        }
    )
    .token;
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;

    let identity = c
        .get_token_identity(req(&token, Empty {}))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(identity.token_status, "expired");
    assert!(identity.capabilities.is_empty());
    assert_eq!(
        c.list_repositories(req(&token, Page::default()))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
}

#[tokio::test]
async fn scoped_audit_token_is_limited_to_instance_admins() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let admin = activate(&mut c).await;
    let scoped = call!(
        c,
        &admin,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["audit:read".into()],
            ..Default::default()
        }
    )
    .token;
    let events = call!(c, &scoped, list_access_log, Page::default());
    assert!(!events.epoch.is_empty());
    assert!(
        call!(c, &scoped, get_token_identity, Empty {})
            .capabilities
            .iter()
            .any(|capability| capability == "audit.read")
    );

    let user = c
        .register(registration("reader", "reader secure password"))
        .await
        .unwrap()
        .into_inner()
        .token;
    let denied = call!(
        c,
        &user,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["audit:read".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(
        c.list_access_log(req(&denied, Page::default()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
}

#[tokio::test]
async fn password_changes_revoke_other_tokens_and_survive_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let admin = login(&mut c, "opengit", "opengit").await;
    let other = call!(
        c,
        &admin,
        mint_token,
        TokenSpec {
            role: 5,
            ..Default::default()
        }
    );
    let restricted = call!(
        c,
        &admin,
        mint_token,
        TokenSpec {
            role: 1,
            ..Default::default()
        }
    );
    assert_eq!(
        c.change_password(change("opengit", "changed secure password"))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    assert_eq!(
        c.change_password(req(
            &restricted.token,
            change("opengit", "changed secure password"),
        ))
        .await
        .unwrap_err()
        .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.change_password(req(&admin, change("incorrect", "changed secure password")))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    assert_eq!(
        c.change_password(req(&admin, change("opengit", "short")))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    assert!(profile(&mut c, &other.token).await.admin);
    call!(
        c,
        &admin,
        change_password,
        change("opengit", "changed secure password")
    );
    assert!(profile(&mut c, &admin).await.admin);
    for token in [&other.token, &restricted.token] {
        assert_eq!(
            c.profile(req(token, User::default()))
                .await
                .unwrap_err()
                .code(),
            Code::Unauthenticated
        );
    }
    drop(c);
    drop(server);
    let (server, mut c) = start(root).await;
    assert_eq!(
        c.password_login(credentials("opengit", "opengit"))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    let token = login(&mut c, "opengit", "changed secure password").await;
    assert!(profile(&mut c, &token).await.admin);
    let alice = activate(&mut c).await;
    call!(
        c,
        &alice,
        set_disabled,
        User {
            login: "opengit".into(),
            disabled: true,
            ..Default::default()
        }
    );
    drop(c);
    drop(server);
    let (_server, mut c) = start(root).await;
    for password in ["opengit", "changed secure password"] {
        assert_eq!(
            c.password_login(credentials("opengit", password))
                .await
                .unwrap_err()
                .code(),
            Code::Unauthenticated
        );
    }
    assert!(
        call!(
            c,
            &alice,
            profile,
            User {
                login: "opengit".into(),
                ..Default::default()
            }
        )
        .disabled
    );
}

#[tokio::test]
async fn registration_race_has_one_winner() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let mut other = c.clone();
    let (left, right) = tokio::join!(
        c.register(registration("Race-User", "same secure password")),
        other.register(registration("RACE-USER", "same secure password")),
    );
    assert_eq!(usize::from(left.is_ok()) + usize::from(right.is_ok()), 1);
    let error = if let Err(error) = left {
        error
    } else {
        right.unwrap_err()
    };
    assert_eq!(error.code(), Code::AlreadyExists);
    let user = login(&mut c, "race-user", "same secure password").await;
    assert!(!profile(&mut c, &user).await.admin);
}

#[tokio::test]
async fn password_login_and_registration_are_rate_limited() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    for _ in 0..10 {
        assert_eq!(
            c.password_login(credentials("missing-user", "wrong password"))
                .await
                .unwrap_err()
                .code(),
            Code::Unauthenticated
        );
    }
    assert_eq!(
        c.password_login(credentials("MISSING-USER", "wrong password"))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    // 独立账号受同一来源限制，无法仅靠更换用户名绕过入口预算。
    for index in 0..19 {
        assert_eq!(
            c.password_login(credentials(&format!("missing-{index}"), "wrong password"))
                .await
                .unwrap_err()
                .code(),
            Code::Unauthenticated
        );
    }
    assert_eq!(
        c.password_login(credentials("opengit", "opengit"))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    for _ in 0..10 {
        assert_eq!(
            c.register(registration("invalid/name", "valid password"))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(
        c.register(registration("new-user", "valid password"))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    // 入口保护不会限制已有 PAT 的正常认证。
    let admin = activate(&mut c).await;
    assert!(profile(&mut c, &admin).await.admin);
}

#[tokio::test]
async fn password_accounts_survive_backup_and_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let backup = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    let (server, mut c) = start(&root).await;
    let admin = login(&mut c, "opengit", "opengit").await;
    call!(
        c,
        &admin,
        change_password,
        change("opengit", "administrator backup password")
    );
    c.register(registration("backup-user", "restorable user password"))
        .await
        .unwrap();
    drop(c);
    drop(server);
    assert!(
        Command::new(SERVER)
            .env("OPENGIT_DATA", &root)
            .arg("backup")
            .arg(&backup)
            .status()
            .unwrap()
            .success()
    );
    let mut restore = Command::new(SERVER);
    restored_database(&mut restore);
    assert!(
        restore
            .env("OPENGIT_DATA", &dest)
            .env("OPENGIT_RECOVERY_TOKEN", SECRET)
            .arg("restore")
            .arg(&backup)
            .status()
            .unwrap()
            .success()
    );
    let (_server, mut c) = start(&dest).await;
    for identity in ["backup-user", "backup-user@example.com"] {
        let token = login(&mut c, identity, "restorable user password").await;
        let user = profile(&mut c, &token).await;
        assert_eq!(user.login, "backup-user");
        assert!(!user.admin);
    }
    let token = login(&mut c, "opengit", "administrator backup password").await;
    assert!(profile(&mut c, &token).await.admin);
    assert_eq!(
        c.password_login(credentials("opengit", "opengit"))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
}

#[tokio::test]
async fn token_identity_is_self_only_and_is_revoked_immediately() {
    let tmp = tempfile::tempdir().unwrap();
    let (server, mut c) = start(tmp.path()).await;
    let fingerprint = c
        .health(Empty {})
        .await
        .unwrap()
        .into_inner()
        .instance_fingerprint;
    assert_eq!(fingerprint.len(), 64);
    assert_eq!(
        c.get_token_identity(Empty {}).await.unwrap_err().code(),
        Code::Unauthenticated
    );
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let user = call!(c, &bob, get_token_identity, Empty {});
    assert_eq!(user.login, "bob");
    assert!(!user.service && user.repo.is_empty() && user.scopes.is_empty());
    assert!(
        user.capabilities
            .iter()
            .any(|value| value == "organization.members.write")
    );
    assert!(
        !user
            .capabilities
            .iter()
            .any(|value| value == "members.write")
    );
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "identity".into(),
            ..Default::default()
        }
    );
    for service in [true, false] {
        let scoped = call!(
            c,
            &alice,
            mint_token,
            TokenSpec {
                role: 1,
                service,
                repo: if service {
                    repo.id.clone()
                } else {
                    String::new()
                },
                scopes: vec!["code:read".into()],
                ..Default::default()
            }
        );
        let identity = call!(c, &scoped.token, get_token_identity, Empty {});
        assert_eq!(identity.login, "alice");
        assert_eq!(identity.role, 1);
        assert_eq!(identity.service, service);
        assert_eq!(identity.repo, if service { repo.id.as_str() } else { "" });
        assert_eq!(identity.scopes, ["code:read"]);
        assert_eq!(identity.instance_fingerprint, fingerprint);
        assert!(identity.capabilities.iter().any(|v| v == "code.read"));
        assert!(!identity.capabilities.iter().any(|v| v == "git.push"));
        assert!(
            !identity
                .capabilities
                .iter()
                .any(|v| v.starts_with("organization."))
        );
        let capability_set = call!(
            c,
            &scoped.token,
            get_capabilities,
            CapabilityQuery {
                repo: repo.id.clone()
            }
        );
        assert_eq!(capability_set.repo, repo.id);
        assert!(capability_set.capabilities.iter().any(|v| v == "code.read"));
        assert!(!capability_set.capabilities.iter().any(|v| v == "git.push"));
        assert_eq!(
            c.profile(req(
                &scoped.token,
                User {
                    login: "bob".into(),
                    ..Default::default()
                }
            ))
            .await
            .unwrap_err()
            .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.list_tokens(req(&scoped.token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        call!(c, &alice, revoke_token, Key { id: scoped.id });
        assert_eq!(
            c.get_token_identity(req(&scoped.token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::Unauthenticated
        );
    }
    drop(c);
    drop(server);
    let (_server, mut c) = start(tmp.path()).await;
    assert_eq!(
        c.health(Empty {})
            .await
            .unwrap()
            .into_inner()
            .instance_fingerprint,
        fingerprint
    );
}
