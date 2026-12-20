// [INPUT]: 两个真实用户、受限令牌、顺序迁移与独立恢复实例
// [OUTPUT]: 本人语言偏好、身份隔离、参数校验、重启与双引擎备份恢复回归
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
            password: "restorable preference password".into(),
        })
        .await
        .unwrap()
        .into_inner()
        .token;
    call!(c, &alice, update_user_preferences, language("zh-CN"));
    call!(c, &bob, update_user_preferences, language("en"));
    drop(c);
    drop(server);
    let (server, mut c) = start(&root).await;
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
        call!(c, SECRET, get_user_preferences, Empty {}),
        language("zh-CN")
    );
    let bob = c
        .password_login(PasswordCredentials {
            login: "bob".into(),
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
