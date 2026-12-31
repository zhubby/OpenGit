// [INPUT]: 使用不同账号邮箱的两个真实用户、受限令牌、顺序迁移与独立恢复实例
// [OUTPUT]: 只读资料默认值、置顶和布局版本与跨引擎回读、随机头像、邮箱设置、组织通知、本人语言偏好、身份隔离、参数校验、重启与双引擎备份恢复回归
// [POS]: 仅操作测试自建目录与回环 gRPC 服务，不修改常驻集群
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn language(value: &str) -> UserPreferences {
    UserPreferences {
        language: value.into(),
    }
}

#[tokio::test]
async fn own_preferences_and_restricted_tokens() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    assert_eq!(
        c.get_user_preferences(Empty {}).await.unwrap_err().code(),
        Code::Unauthenticated
    );
    assert_eq!(
        c.update_user_preferences(language("en"))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    for token in [&alice, &bob] {
        assert_eq!(
            call!(c, token, get_user_preferences, Empty {}),
            language("auto")
        );
    }
    for value in ["zh-CN", "en", "auto", "zh-CN"] {
        assert_eq!(
            call!(c, &alice, update_user_preferences, language(value)),
            language(value)
        );
        assert_eq!(
            call!(c, &alice, get_user_preferences, Empty {}),
            language(value)
        );
        assert_eq!(
            call!(c, &bob, get_user_preferences, Empty {}),
            language("auto")
        );
    }
    assert_eq!(
        call!(c, &bob, update_user_preferences, language("en")),
        language("en")
    );
    for value in ["", "zh", "zh-cn", "zh-TW", "fr", "auto ", &"e".repeat(256)] {
        assert_eq!(
            c.update_user_preferences(req(&alice, language(value)))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(
        call!(c, &alice, get_user_preferences, Empty {}),
        language("zh-CN")
    );
    let first = call!(c, &alice, randomize_avatar, Empty {});
    assert_eq!(first.login, "alice");
    assert_eq!(first.avatar_seed.len(), 32);
    let second = call!(c, &alice, randomize_avatar, Empty {});
    assert_ne!(first.avatar_seed, second.avatar_seed);
    let names = AvatarQuery {
        logins: vec!["alice".into(), "bob".into()],
    };
    let avatars = call!(c, &bob, get_avatars, names);
    assert_eq!(avatars.seeds.len(), 1);
    assert_eq!(avatars.seeds["alice"], second.avatar_seed);
    assert!(
        call!(c, &bob, profile, User::default())
            .avatar_seed
            .is_empty()
    );
    assert_eq!(
        call!(
            c,
            &alice,
            profile,
            User {
                avatar_seed: "custom".into(),
                ..Default::default()
            }
        )
        .avatar_seed,
        second.avatar_seed
    );
    assert_eq!(
        c.get_avatars(req(
            &alice,
            AvatarQuery {
                logins: vec!["alice".into(); 201]
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::InvalidArgument
    );
    assert_eq!(
        c.get_mail_settings(req(&bob, Empty {}))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.update_mail_settings(req(&bob, MailSettings::default()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert!(!call!(c, &alice, get_email_preferences, Empty {}).available);
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "preferences".into(),
            ..Default::default()
        }
    );
    for spec in [
        TokenSpec {
            repo: repo.id.clone(),
            role: 5,
            ..Default::default()
        },
        TokenSpec {
            repo: repo.id,
            role: 5,
            service: true,
            ..Default::default()
        },
        TokenSpec {
            role: 5,
            scopes: vec!["issues:write".into()],
            ..Default::default()
        },
        TokenSpec {
            role: 1,
            ..Default::default()
        },
    ] {
        let token = call!(c, &alice, mint_token, spec);
        assert_eq!(
            c.randomize_avatar(req(&token.token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.get_mail_settings(req(&token.token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.get_email_preferences(req(&token.token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.update_email_preferences(req(&token.token, EmailPreferences::default()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.get_user_preferences(req(&token.token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.update_user_preferences(req(&token.token, language("en")))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
    }
    assert_eq!(
        call!(c, &bob, get_user_preferences, Empty {}),
        language("en")
    );
    assert_eq!(
        call!(c, &alice, get_user_preferences, Empty {}),
        language("zh-CN")
    );
}

#[tokio::test]
async fn preferences_survive_restart_and_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let alice = activate(&mut c).await;
    let bob = c
        .register(PasswordCredentials {
            login: "bob".into(),
            email: "bob@example.com".into(),
            password: "restorable preference password".into(),
        })
        .await
        .unwrap()
        .into_inner()
        .token;
    call!(c, &alice, update_user_preferences, language("zh-CN"));
    call!(c, &bob, update_user_preferences, language("en"));
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "pinned".into(),
            ..Default::default()
        }
    );
    let profile = call!(
        c,
        &alice,
        update_public_profile,
        ProfilePatch {
            bio: Some("restored bio".into()),
            status: Some("away".into()),
            status_expires: Some(2_100_000_000),
            version: 1,
            ..Default::default()
        }
    );
    let pins = call!(
        c,
        &alice,
        update_pinned_repositories,
        PinnedRepositories {
            repositories: vec![repo.id],
            version: profile.version,
        }
    );
    let mut layout = call!(c, &alice, get_home_layout, Empty {});
    layout.blocks.reverse();
    let layout = call!(c, &alice, update_home_layout, layout);
    let org = Org {
        name: "acme".into(),
        ..Default::default()
    };
    call!(c, &alice, create_organization, org.clone());
    let notifications = OrgNotificationSettings {
        org: org.name.clone(),
        email_enabled: false,
    };
    call!(
        c,
        &alice,
        update_org_notification_settings,
        notifications.clone()
    );
    let avatar = call!(c, &alice, randomize_avatar, Empty {}).avatar_seed;
    let mail = MailSettings {
        enabled: true,
        host: "smtp.example.invalid".into(),
        port: 465,
        security: "tls".into(),
        sender: "from@example.invalid".into(),
        username: "sender".into(),
        password: "test-only".into(),
        ..Default::default()
    };
    let stored = call!(c, &alice, update_mail_settings, mail);
    assert!(stored.has_password && stored.password.is_empty());
    let prefs = EmailPreferences {
        email: "alice@example.invalid".into(),
        ..Default::default()
    };
    call!(c, &alice, update_email_preferences, prefs);
    assert!(
        call!(c, &bob, get_email_preferences, Empty {})
            .email
            .is_empty()
    );
    drop(c);
    drop(server);
    let (server, mut c) = start(&root).await;
    assert_eq!(
        call!(c, &alice, profile, User::default()).avatar_seed,
        avatar
    );
    assert_eq!(call!(c, &alice, get_mail_settings, Empty {}), stored);
    assert_eq!(
        call!(c, &alice, get_org_notification_settings, org.clone()),
        notifications
    );
    assert_eq!(
        call!(c, &alice, get_user_preferences, Empty {}),
        language("zh-CN")
    );
    assert_eq!(
        call!(c, &bob, get_user_preferences, Empty {}),
        language("en")
    );
    drop(c);
    drop(server);
    let backup = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    for (op, path) in [("backup", &root), ("restore", &dest), ("verify", &dest)] {
        let mut command = Command::new(SERVER);
        if path == &dest {
            restored_database(&mut command);
        }
        assert!(
            command
                .env("OPENGIT_DATA", path)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .arg(op)
                .arg(&backup)
                .status()
                .unwrap()
                .success()
        );
    }
    let (_server, mut c) = start(&dest).await;
    assert_eq!(
        call!(c, SECRET, profile, User::default()).avatar_seed,
        avatar
    );
    let restored = call!(c, SECRET, get_public_profile, ProfileQuery::default());
    assert_eq!(restored.bio, profile.bio);
    assert_eq!(restored.status, profile.status);
    assert_eq!(restored.status_expires, 2_100_000_000);
    assert_eq!(call!(c, SECRET, get_pinned_repositories, Empty {}), pins);
    assert_eq!(call!(c, SECRET, get_home_layout, Empty {}), layout);
    let restored = call!(c, SECRET, get_mail_settings, Empty {});
    assert_eq!(
        call!(c, SECRET, get_org_notification_settings, org),
        notifications
    );
    assert!(!restored.enabled && !restored.has_password && restored.password.is_empty());
    let restored = call!(c, SECRET, get_email_preferences, Empty {});
    assert!(!restored.available && !restored.enabled && !restored.verified);
    assert_eq!(restored.email, "alice@example.invalid");
    assert_eq!(
        call!(c, SECRET, get_user_preferences, Empty {}),
        language("zh-CN")
    );
    let bob = c
        .password_login(PasswordCredentials {
            login: "bob".into(),
            email: String::new(),
            password: "restorable preference password".into(),
        })
        .await
        .unwrap()
        .into_inner()
        .token;
    assert_eq!(
        call!(c, &bob, get_user_preferences, Empty {}),
        language("en")
    );
    call!(c, SECRET, update_user_preferences, language("auto"));
    assert_eq!(
        call!(c, SECRET, get_user_preferences, Empty {}),
        language("auto")
    );
}

#[tokio::test]
async fn repository_restore_preserves_current_account_preferences() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let backup = tmp.path().join("backup");
    let (server, mut c) = start(&root).await;
    let alice = activate(&mut c).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "personal-settings".into(),
            readme: true,
            ..Default::default()
        }
    );
    let issue = call!(
        c,
        &alice,
        create_issue,
        NewItem {
            repo: repo.id.clone(),
            title: "before backup".into(),
            ..Default::default()
        }
    );
    call!(c, &alice, update_user_preferences, language("zh-CN"));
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
    let (server, mut c) = start(&root).await;
    call!(c, &alice, update_user_preferences, language("en"));
    call!(
        c,
        &alice,
        update_item,
        EditItem {
            repo: repo.id.clone(),
            number: issue.number,
            version: issue.version,
            title: Some("after backup".into()),
            ..Default::default()
        }
    );
    drop(c);
    drop(server);
    assert!(
        Command::new(SERVER)
            .env("OPENGIT_DATA", &root)
            .arg("restore-repo")
            .arg(&backup)
            .arg(&repo.id)
            .arg("--replace")
            .status()
            .unwrap()
            .success()
    );
    let (_server, mut c) = start(&root).await;
    assert_eq!(
        call!(c, &alice, get_user_preferences, Empty {}),
        language("en")
    );
    assert_eq!(
        call!(
            c,
            &alice,
            get_item,
            ItemKey {
                repo: repo.id,
                number: issue.number
            }
        )
        .title,
        "before backup"
    );
}

#[tokio::test]
async fn profile_reads_need_no_writes() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let user = activate(&mut c).await;
    // SQLite 强制保留写锁，PostgreSQL 依赖 RPC 自身的 READ ONLY 事务。
    let writer = tmp.path().join("meta.db").is_file().then(|| {
        let db = rusqlite::Connection::open(tmp.path().join("meta.db")).unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        db
    });
    let profile = call!(c, &user, get_public_profile, ProfileQuery::default());
    assert_eq!(profile.login, "alice");
    assert_eq!(profile.version, 1);
    assert!(profile.bio.is_empty() && profile.status.is_empty() && profile.website.is_empty());
    assert_eq!(profile.status_expires, 0);
    let pins = call!(c, &user, get_pinned_repositories, Empty {});
    assert_eq!(pins.version, 1);
    assert!(pins.repositories.is_empty());
    let mut layout = call!(c, &user, get_home_layout, Empty {});
    assert_eq!(layout.version, 1);
    assert_eq!(layout.blocks.first().unwrap(), "welcome");
    drop(writer);
    let updated = call!(
        c,
        &user,
        update_public_profile,
        ProfilePatch {
            bio: Some("new bio".into()),
            version: profile.version,
            ..Default::default()
        }
    );
    assert_eq!(updated.version, 2);
    assert_eq!(
        call!(c, &user, get_public_profile, ProfileQuery::default()).bio,
        "new bio"
    );
    assert_eq!(
        call!(c, &user, get_pinned_repositories, Empty {}).version,
        2
    );
    layout.blocks.reverse();
    let saved = call!(c, &user, update_home_layout, layout.clone());
    assert_eq!(saved.version, 2);
    assert_eq!(saved.blocks, layout.blocks);
    assert_eq!(call!(c, &user, get_home_layout, Empty {}), saved);
}
