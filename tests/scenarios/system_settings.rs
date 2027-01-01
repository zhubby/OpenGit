// [INPUT]: 隔离服务进程、管理员与普通用户、受限令牌和初始环境配置
// [OUTPUT]: 系统限额权限、磁盘预留与旧客户端兼容、并发保存、审计、重启回读、订阅增减与请求限频回归
// [POS]: 真实 gRPC 测试，仅修改本次启动的临时实例
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[tokio::test]
async fn system_settings_access_versions_and_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let mut command = Command::new(SERVER);
    command
        .env("OPENGIT_GIT_TRANSFERS", "22")
        .env("OPENGIT_WEB_READERS", "411");
    let (server, mut c, _) = spawn_server(tmp.path(), command).await;
    let token = activate(&mut c).await;
    let user = invite(&mut c, &token).await;
    let scoped = call!(
        c,
        &token,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["events:read".into()],
            ..Default::default()
        }
    )
    .token;
    let initial = call!(c, &token, get_system_settings, Empty {});
    assert_eq!(
        (initial.revision, initial.git_transfers, initial.web_readers),
        (0, 22, 411)
    );
    assert_eq!(
        c.get_system_settings(Empty {}).await.unwrap_err().code(),
        Code::Unauthenticated
    );
    assert_eq!(
        c.get_event_stream_limits(Empty {})
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    for denied in [&user, &scoped] {
        assert_eq!(
            c.get_system_settings(req(denied, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.update_system_settings(req(denied, initial))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            call!(c, denied, get_event_stream_limits, Empty {}).web_readers,
            411
        );
    }
    let code_only = call!(
        c,
        &token,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["code:read".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(
        c.get_event_stream_limits(req(&code_only, Empty {}))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    for invalid in [
        SystemSettings {
            git_transfers: 0,
            ..initial
        },
        SystemSettings {
            file_transfers: 513,
            ..initial
        },
        SystemSettings {
            archive_transfers: 129,
            ..initial
        },
        SystemSettings {
            subscriptions: 0,
            ..initial
        },
        SystemSettings {
            subscription_queries: 17,
            ..initial
        },
        SystemSettings {
            transfer_wait_ms: 30001,
            ..initial
        },
        SystemSettings {
            web_readers: 4097,
            ..initial
        },
        SystemSettings {
            retry_seconds: 301,
            ..initial
        },
        SystemSettings {
            requests_per_minute: 59,
            ..initial
        },
        SystemSettings {
            requests_per_minute: 10_000_001,
            ..initial
        },
    ] {
        assert_eq!(
            c.update_system_settings(req(&token, invalid))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(call!(c, &token, get_system_settings, Empty {}), initial);
    let mut other = c.clone();
    let change = SystemSettings {
        web_readers: 2,
        requests_per_minute: 0,
        transfer_wait_ms: 0,
        ..initial
    };
    let (a, b) = tokio::join!(
        c.update_system_settings(req(&token, change)),
        other.update_system_settings(req(
            &token,
            SystemSettings {
                web_readers: 3,
                ..change
            }
        )),
    );
    let saved = match (a, b) {
        (Ok(ok), Err(err)) | (Err(err), Ok(ok)) => {
            assert_eq!(err.code(), Code::Aborted);
            ok.into_inner()
        }
        _ => panic!("expected only one successful save"),
    };
    assert_eq!(saved.revision, 1);
    assert_eq!(call!(c, &token, get_system_settings, Empty {}), saved);
    assert_eq!(
        call!(c, &scoped, get_event_stream_limits, Empty {}).web_readers,
        saved.web_readers
    );
    let access = call!(c, &token, list_access_log, Page::default());
    assert_eq!(
        access
            .events
            .iter()
            .filter(|e| e.action == "system.settings.updated" && e.actor == "alice")
            .count(),
        1
    );
    drop(server);
    let mut restart = Command::new(SERVER);
    restart
        .env("OPENGIT_GIT_TRANSFERS", "1")
        .env("OPENGIT_WEB_READERS", "1");
    let (_server, mut c, _) = spawn_server(tmp.path(), restart).await;
    assert_eq!(call!(c, &token, get_system_settings, Empty {}), saved);
    assert_eq!(
        c.update_system_settings(req(&token, initial))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
}

#[tokio::test]
async fn system_settings_live_subscriptions_and_request_rate() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let token = activate(&mut c).await;
    let query = EventQuery {
        repo: super::upkeep::create(&mut c, &token, "limits").await,
        ..Default::default()
    };
    let mut settings = call!(c, &token, get_system_settings, Empty {});
    let first = call!(c, &token, subscribe, query.clone());
    let second = call!(c, &token, subscribe, query.clone());
    settings.subscriptions = 1;
    settings = call!(c, &token, update_system_settings, settings);
    let error = c.subscribe(req(&token, query.clone())).await.unwrap_err();
    assert_eq!(error.code(), Code::ResourceExhausted);
    assert_eq!(
        error.metadata().get("x-opengit-stream-limit").unwrap(),
        "capacity"
    );
    assert_eq!(call!(c, &token, stats, Empty {}).active_streams, 2);
    settings.subscriptions = 3;
    settings = call!(c, &token, update_system_settings, settings);
    let third = call!(c, &token, subscribe, query);
    assert_eq!(call!(c, &token, stats, Empty {}).active_streams, 3);
    drop((first, second, third));
    settings.requests_per_minute = 0;
    settings = call!(c, &token, update_system_settings, settings);
    for _ in 0..65 {
        call!(c, &token, get_system_settings, Empty {});
    }
    settings.requests_per_minute = 60;
    call!(c, &token, update_system_settings, settings);
    for i in 0..=60 {
        if let Err(error) = c.get_system_settings(req(&token, Empty {})).await {
            assert_eq!(error.code(), Code::ResourceExhausted);
            assert!(error.metadata().get("x-opengit-stream-limit").is_none());
            assert!((1..60).contains(&i), "prior counts must survive the change");
            return;
        }
    }
    panic!("updated rate was not enforced");
}

#[tokio::test]
async fn system_settings_space_and_legacy_updates() {
    let tmp = tempfile::tempdir().unwrap();
    let mut command = Command::new(SERVER);
    command
        .env("OPENGIT_MIN_FREE_BYTES", "4096")
        .env("OPENGIT_REF_RETENTION_DAYS", "45")
        .env("OPENGIT_VERIFY_INTERVAL_SECONDS", "86400");
    let (server, mut c, _) = spawn_server(tmp.path(), command).await;
    let token = activate(&mut c).await;
    let mut settings = call!(c, &token, get_system_settings, Empty {});
    assert_eq!(settings.min_free_bytes, Some(4096));
    assert_eq!(settings.ref_retention_days, Some(45));
    assert_eq!(settings.verify_interval_seconds, Some(86400));
    for invalid in [
        SystemSettings {
            verify_interval_seconds: Some(31_536_001),
            ..settings
        },
        SystemSettings {
            gc_interval_seconds: Some(31_536_001),
            ..settings
        },
        SystemSettings {
            ref_retention_days: Some(0),
            ..settings
        },
        SystemSettings {
            ref_retention_days: Some(3651),
            ..settings
        },
        SystemSettings {
            min_free_bytes: Some(9_007_199_254_740_992),
            ..settings
        },
    ] {
        assert_eq!(
            c.update_system_settings(req(&token, invalid))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    settings.min_free_bytes = Some(9_007_199_254_740_991);
    settings = call!(c, &token, update_system_settings, settings);
    assert_eq!(call!(c, &token, profile, User::default()).login, "alice");
    let edit = User {
        display: "new display".into(),
        ..Default::default()
    };
    assert_eq!(
        c.profile(req(&token, edit)).await.unwrap_err().code(),
        Code::ResourceExhausted
    );
    let repo = NewRepo {
        name: "space".into(),
        ..Default::default()
    };
    assert_eq!(
        c.create_repository(req(&token, repo.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    settings.min_free_bytes = Some(0);
    settings = call!(c, &token, update_system_settings, settings);
    call!(c, &token, create_repository, repo);
    let legacy = SystemSettings {
        min_free_bytes: None,
        verify_interval_seconds: None,
        gc_interval_seconds: None,
        ref_retention_days: None,
        ..settings
    };
    let saved = call!(c, &token, update_system_settings, legacy);
    assert_eq!(
        saved,
        SystemSettings {
            revision: settings.revision + 1,
            ..settings
        }
    );
    drop(server);
    let (_server, mut c) = start(tmp.path()).await;
    assert_eq!(call!(c, &token, get_system_settings, Empty {}), saved);
}
