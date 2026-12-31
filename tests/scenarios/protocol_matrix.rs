// [INPUT]: 真实回环服务、当前生成客户端、1.17 基线和当前版本的 og 与 Git 适配器。
// [OUTPUT]: Protocol 1.18.1 的元数据、错误、能力、幂等、讨论作者与角色变更和事件游标兼容矩阵。
// [POS]: 真实 gRPC 回归，不以 fixture 或只生成绑定替代服务端验收。
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use prost::Message;

#[tokio::test]
async fn request_metadata_and_error_contract_are_stable() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;

    let mut health = Request::new(Empty {});
    health
        .metadata_mut()
        .insert("x-request-id", "matrix-health".parse().unwrap());
    let response = client.health(health).await.unwrap();
    assert_eq!(
        response.metadata().get("x-request-id").unwrap(),
        "matrix-health"
    );
    assert_eq!(
        response.metadata().get("x-opengit-server-version").unwrap(),
        env!("CARGO_PKG_VERSION")
    );

    let mut identity = Request::new(Empty {});
    identity
        .metadata_mut()
        .insert("x-request-id", "matrix-auth".parse().unwrap());
    let error = client.get_token_identity(identity).await.unwrap_err();
    assert_eq!(error.code(), Code::Unauthenticated);
    assert_eq!(error.metadata().get("x-request-id").unwrap(), "matrix-auth");
    assert_eq!(
        error.metadata().get("x-opengit-error-code").unwrap(),
        "UNAUTHENTICATED"
    );
    assert_eq!(
        error.metadata().get("x-opengit-retryable").unwrap(),
        "false"
    );
}

#[tokio::test]
async fn health_and_capabilities_are_consistent() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;
    let token = activate(&mut client).await;

    let health = client
        .health(Request::new(Empty {}))
        .await
        .unwrap()
        .into_inner();
    assert!(health.ready);
    assert!(matches!(health.database.as_str(), "sqlite" | "postgres"));
    assert!(!health.instance_fingerprint.is_empty());
    assert!(!health.capabilities.is_empty());

    let capabilities = call!(client, &token, get_capabilities, CapabilityQuery::default());
    assert_eq!(capabilities.protocol_version, "opengit.v1");
    assert_eq!(
        capabilities.instance_fingerprint,
        health.instance_fingerprint
    );
    assert!(
        capabilities
            .capabilities
            .iter()
            .any(|cap| cap == "organization.members.write")
    );
    assert!(
        !health
            .capabilities
            .iter()
            .any(|cap| cap.ends_with(".write"))
    );
    let private = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "private".into(),
            ..Default::default()
        }
    );
    let query = CapabilityQuery { repo: private.id };
    let bob = invite(&mut client, &token).await;
    let hidden = client
        .get_capabilities(req(&bob, query.clone()))
        .await
        .unwrap_err();
    assert_eq!(hidden.code(), Code::NotFound);
    assert_eq!(
        hidden.metadata().get("x-opengit-error-code").unwrap(),
        "NOT_FOUND"
    );
    let grant = |role| Grant {
        repo: query.repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(client, &token, set_collaborator, grant(1));
    let reader = call!(client, &bob, get_capabilities, query.clone());
    assert_eq!(reader.role, 1);
    assert!(reader.capabilities.iter().any(|cap| cap == "git.fetch"));
    assert!(!reader.capabilities.iter().any(|cap| cap == "git.push"));
    call!(client, &token, set_collaborator, grant(0));
    assert_eq!(
        client
            .get_capabilities(req(&bob, query.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(
        client,
        &token,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    assert_eq!(
        client
            .get_capabilities(req(&bob, query))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
}

#[tokio::test]
async fn idempotency_replay_and_conflict_are_distinguishable() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;
    let token = activate(&mut client).await;
    let create = |name: &str| {
        let mut request = req(
            &token,
            NewRepo {
                name: name.into(),
                ..Default::default()
            },
        );
        request
            .metadata_mut()
            .insert("idempotency-key", "matrix-repository".parse().unwrap());
        request
    };
    let repository = client
        .create_repository(create("matrix"))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(
        client
            .create_repository(create("matrix"))
            .await
            .unwrap()
            .into_inner(),
        repository
    );
    let receipt = call!(
        client,
        &token,
        get_operation_receipt,
        OperationReceiptQuery {
            method: "create_repository".into(),
            key: "matrix-repository".into(),
        }
    );
    assert_eq!(receipt.result_type, "opengit.v1.Repository");
    assert_eq!(
        Repository::decode(receipt.result.as_slice()).unwrap(),
        repository
    );
    let error = client
        .create_repository(create("different"))
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::Aborted);
    assert_eq!(
        error.metadata().get("x-opengit-error-code").unwrap(),
        "ABORTED"
    );
    assert_eq!(
        error.metadata().get("x-opengit-retryable").unwrap(),
        "false"
    );
}

#[tokio::test]
async fn event_epoch_cursor_and_int64_boundary_are_bound() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;
    let token = activate(&mut client).await;
    let repository = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            name: "events".into(),
            ..Default::default()
        }
    );

    let latest = call!(
        client,
        &token,
        list_events,
        EventQuery {
            repo: repository.id.clone(),
            latest: true,
            limit: 50,
            ..Default::default()
        }
    );
    assert!(!latest.epoch.is_empty());
    assert!(!latest.events.is_empty());
    assert!(
        latest
            .events
            .windows(2)
            .all(|events| events[0].id < events[1].id)
    );
    let after = latest.events.last().unwrap().id;

    let issue = call!(
        client,
        &token,
        create_issue,
        NewItem {
            repo: repository.id.clone(),
            title: "after snapshot".into(),
            ..Default::default()
        }
    );
    let continued = call!(
        client,
        &token,
        list_events,
        EventQuery {
            repo: repository.id.clone(),
            after,
            epoch: latest.epoch.clone(),
            limit: 50,
            ..Default::default()
        }
    );
    assert_eq!(continued.epoch, latest.epoch);
    assert!(
        continued
            .events
            .iter()
            .any(|event| event.number == issue.number)
    );
    assert!(
        continued
            .events
            .iter()
            .all(|event| event.id > after && event.epoch == latest.epoch)
    );

    let error = client
        .list_events(req(
            &token,
            EventQuery {
                repo: repository.id,
                after,
                epoch: "forged-epoch".into(),
                limit: 1,
                ..Default::default()
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::OutOfRange);
    assert_eq!(
        error.metadata().get("x-opengit-error-code").unwrap(),
        "OUT_OF_RANGE"
    );

    let boundary = call!(
        client,
        &token,
        list_events,
        EventQuery {
            repo: "alice/events".into(),
            after: i64::MAX,
            epoch: latest.epoch,
            limit: 1,
            ..Default::default()
        }
    );
    assert!(boundary.events.is_empty());
}

// 两个版本的构建号可能相同。运行时再核对元数据和缺失 RPC，避免误测同版二进制。
#[tokio::test]
#[ignore = "由 bash tests/protocol-compat.sh 编译并传入固定的 1.17 基线"]
async fn cross_version() {
    let legacy = env::var("OPENGIT_TEST_LEGACY_BIN").expect("bash tests/protocol-compat.sh");
    let bin = Path::new(&legacy);
    let old_server = bin.join("opengit");
    let old_cli = bin.join("og");

    for (server_path, cli, old_core) in [
        (Path::new(SERVER), old_cli.as_path(), false),
        (
            old_server.as_path(),
            Path::new(env!("CARGO_BIN_EXE_og")),
            true,
        ),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let mut command = Command::new(server_path);
        for (key, _) in env::vars_os() {
            if key.to_string_lossy().starts_with("OPENGIT_") {
                command.env_remove(key);
            }
        }
        command.env("OPENGIT_DATABASE", "sqlite");
        let (server, mut client, _) = spawn_server(&tmp.path().join("data"), command).await;
        let health = client.health(Empty {}).await.unwrap();
        assert_eq!(health.metadata().contains_key("x-request-id"), !old_core);
        assert!(health.get_ref().ready);
        if old_core {
            assert_eq!(health.get_ref().schema_version, 33);
            let missing = client
                .resolve_mapped_user(MappedUserRequest::default())
                .await
                .unwrap_err();
            assert_eq!(missing.code(), Code::Unimplemented);
            assert!(!missing.metadata().contains_key("x-opengit-error-code"));
            let exchange = client
                .exchange_mapped_token(MappedTokenRequest::default())
                .await
                .unwrap_err();
            assert_eq!(exchange.code(), Code::Unimplemented);
            assert!(!exchange.metadata().contains_key("x-opengit-error-code"));
        }
        og::collaboration_workflow(tmp.path(), &server.1, cli.to_str().unwrap());
    }
}

#[tokio::test]
async fn subscribe_keeps_metadata_on_revocation_and_expiry() {
    use tokio::time::{Duration, timeout};
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;
    let owner = activate(&mut client).await;
    let repo = call!(
        client,
        &owner,
        create_repository,
        NewRepo {
            name: "stream".into(),
            ..Default::default()
        }
    )
    .id;
    for ttl in [0, 3] {
        let reader = call!(
            client,
            &owner,
            mint_token,
            TokenSpec {
                role: 1,
                repo: repo.clone(),
                ttl,
                scopes: vec!["events:read".into()],
                ..Default::default()
            }
        );
        let mut query = req(
            &reader.token,
            EventQuery {
                repo: repo.clone(),
                ..Default::default()
            },
        );
        query
            .metadata_mut()
            .insert("x-request-id", "events.trace".parse().unwrap());
        let response = client.subscribe(query).await.unwrap();
        assert_eq!(
            response.metadata().get("x-request-id").unwrap(),
            "events.trace"
        );
        let mut stream = response.into_inner();
        assert!(
            timeout(Duration::from_secs(5), stream.message())
                .await
                .unwrap()
                .unwrap()
                .is_some()
        );
        if ttl == 0 {
            call!(client, &owner, revoke_token, Key { id: reader.id });
        }
        let error = timeout(Duration::from_secs(8), stream.message())
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(error.code(), Code::Unauthenticated);
        for (key, expected) in [
            ("x-request-id", "events.trace"),
            ("x-opengit-server-version", env!("CARGO_PKG_VERSION")),
            ("x-opengit-error-code", "UNAUTHENTICATED"),
            ("x-opengit-retryable", "false"),
        ] {
            assert_eq!(error.metadata().get(key).unwrap(), expected);
        }
    }
}

#[tokio::test]
async fn receipt_and_replay_recheck_role_and_token() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;
    let owner = activate(&mut client).await;
    let bob = invite(&mut client, &owner).await;
    let repo = call!(
        client,
        &owner,
        create_repository,
        NewRepo {
            name: "receipts".into(),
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
    call!(client, &owner, set_collaborator, grant(4));
    let query = || OperationReceiptQuery {
        method: "create_release".into(),
        key: "draft".into(),
    };
    let write = |token: &str, tag: &str| {
        let mut request = req(
            token,
            Release {
                repo: repo.clone(),
                tag: tag.into(),
                draft: true,
                ..Default::default()
            },
        );
        request
            .metadata_mut()
            .insert("idempotency-key", "draft".parse().unwrap());
        request
    };
    macro_rules! rejected {
        ($token:expr, $tag:expr, $code:expr) => {{
            assert_eq!(
                client
                    .get_operation_receipt(req($token, query()))
                    .await
                    .unwrap_err()
                    .code(),
                $code
            );
            assert_eq!(
                client
                    .create_release(write($token, $tag))
                    .await
                    .unwrap_err()
                    .code(),
                $code
            );
        }};
    }
    let first = client
        .create_release(write(&bob, "v1"))
        .await
        .unwrap()
        .into_inner();
    let receipt = call!(client, &bob, get_operation_receipt, query());
    assert_eq!(Release::decode(receipt.result.as_slice()).unwrap(), first);
    assert_eq!(
        client
            .get_operation_receipt(req(&owner, query()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(client, &owner, set_collaborator, grant(1));
    rejected!(&bob, "v1", Code::PermissionDenied);
    call!(client, &owner, set_collaborator, grant(0));
    rejected!(&bob, "v1", Code::NotFound);
    call!(client, &owner, set_collaborator, grant(4));
    for (tag, ttl) in [("v2", 0), ("v3", 3)] {
        let scoped = call!(
            client,
            &bob,
            mint_token,
            TokenSpec {
                role: 4,
                repo: repo.clone(),
                ttl,
                scopes: vec!["releases:write".into()],
                ..Default::default()
            }
        );
        client
            .create_release(write(&scoped.token, tag))
            .await
            .unwrap();
        call!(client, &scoped.token, get_operation_receipt, query());
        if ttl == 0 {
            call!(client, &bob, revoke_token, Key { id: scoped.id });
        } else {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            assert_eq!(
                call!(client, &scoped.token, get_token_identity, Empty {}).token_status,
                "expired"
            );
        }
        rejected!(&scoped.token, tag, Code::Unauthenticated);
    }
    call!(
        client,
        &owner,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    rejected!(&bob, "v1", Code::Unauthenticated);
}

#[tokio::test]
async fn discussion_receipts_follow_authorship_and_current_role() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut client) = start(tmp.path()).await;
    let owner = activate(&mut client).await;
    let bob = invite(&mut client, &owner).await;
    let repo = call!(
        client,
        &owner,
        create_repository,
        NewRepo {
            name: "discussion".into(),
            ..Default::default()
        }
    )
    .id;
    let issue = call!(
        client,
        &owner,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "review".into(),
            ..Default::default()
        }
    );
    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(client, &owner, set_collaborator, grant(1));
    let comment = || Discussion {
        repo: repo.clone(),
        number: issue.number,
        body: "test".into(),
        ..Default::default()
    };
    let mine = call!(client, &bob, comment, comment());
    let other = call!(client, &owner, comment, comment());
    let resolve = |id| {
        let mut request = req(
            &bob,
            Discussion {
                repo: repo.clone(),
                number: issue.number,
                id,
                resolve: Some(true),
                ..Default::default()
            },
        );
        request
            .metadata_mut()
            .insert("idempotency-key", format!("resolve-{id}").parse().unwrap());
        request
    };
    let receipt = |id| {
        req(
            &bob,
            OperationReceiptQuery {
                method: "resolve_discussion".into(),
                key: format!("resolve-{id}"),
            },
        )
    };
    let resolved = client
        .resolve_discussion(resolve(mine.id))
        .await
        .unwrap()
        .into_inner();
    assert!(resolved.resolved);
    assert_eq!(
        client
            .resolve_discussion(resolve(mine.id))
            .await
            .unwrap()
            .into_inner(),
        resolved
    );
    assert_eq!(
        client
            .get_operation_receipt(receipt(mine.id))
            .await
            .unwrap()
            .get_ref()
            .result,
        resolved.encode_to_vec()
    );

    call!(client, &owner, set_collaborator, grant(3));
    client.resolve_discussion(resolve(other.id)).await.unwrap();
    let edit = || {
        let mut request = req(
            &bob,
            EditItem {
                repo: repo.clone(),
                number: issue.number,
                version: issue.version,
                title: Some("updated".into()),
                ..Default::default()
            },
        );
        request
            .metadata_mut()
            .insert("idempotency-key", "edit".parse().unwrap());
        request
    };
    client.update_item(edit()).await.unwrap();
    call!(client, &owner, set_collaborator, grant(1));
    assert_eq!(
        client
            .get_operation_receipt(receipt(other.id))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        client
            .resolve_discussion(resolve(other.id))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        client.update_item(edit()).await.unwrap_err().code(),
        Code::PermissionDenied
    );
    assert_eq!(
        client
            .get_operation_receipt(req(
                &bob,
                OperationReceiptQuery {
                    method: "update_item".into(),
                    key: "edit".into(),
                }
            ))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
}
