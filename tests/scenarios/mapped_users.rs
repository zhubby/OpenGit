// [INPUT]: 独立回环实例、两个个人账号、单仓委托服务凭据及平台用户
// [OUTPUT]: 委托能力探测、自动创建与重试、单仓权限、真实操作作者、凭据轮换、备份恢复与即时撤权验证
// [POS]: SQLite 和 PostgreSQL 共用真实 gRPC 服务，不访问外部实例
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn delegation(repo: &str) -> TokenSpec {
    TokenSpec {
        service: true,
        role: 1,
        repo: repo.into(),
        scopes: vec!["code:read".into(), "identity:delegate".into()],
        ..Default::default()
    }
}

fn request(repo: &str) -> MappedUserRequest {
    MappedUserRequest {
        user_id: "u-1".into(),
        source_id: "src-1".into(),
        repo: repo.into(),
        owner: "alice".into(),
        display_name: "bob".into(),
        provision: true,
        ..Default::default()
    }
}

fn exchange(x: &MappedUserRequest, login: &str) -> MappedTokenRequest {
    MappedTokenRequest {
        user_id: x.user_id.clone(),
        source_id: x.source_id.clone(),
        repo: x.repo.clone(),
        owner: x.owner.clone(),
        login: login.into(),
        role: 3,
        scopes: vec!["issues:write".into(), "code:write".into()],
    }
}

async fn repository(c: &mut Client, a: &str, name: &str) -> String {
    call!(
        c,
        a,
        create_repository,
        NewRepo {
            name: name.into(),
            ..Default::default()
        }
    )
    .id
}

#[tokio::test]
async fn mapped_provision_and_revoke() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = repository(&mut c, &a, "project").await;
    let other = repository(&mut c, &a, "other").await;
    let spec = delegation(&repo);
    let platform = call!(c, &a, mint_token, spec.clone());
    let d = &platform.token;
    for (token, expected) in [(&a, false), (d, true)] {
        let caps = call!(
            c,
            token,
            get_capabilities,
            CapabilityQuery { repo: repo.clone() }
        );
        assert_eq!(
            caps.capabilities
                .iter()
                .any(|cap| cap == "identity.delegate"),
            expected
        );
    }
    let x = request(&repo);
    for invalid in [
        TokenSpec {
            service: false,
            ..spec.clone()
        },
        TokenSpec {
            role: 5,
            ..spec.clone()
        },
        TokenSpec {
            repo: String::new(),
            ..spec.clone()
        },
        TokenSpec {
            scopes: vec!["identity:delegate".into()],
            ..spec.clone()
        },
    ] {
        assert!(c.mint_token(req(&a, invalid)).await.is_err());
    }
    let owned = repository(&mut c, &b, "personal").await;
    assert!(c.mint_token(req(&b, delegation(&owned))).await.is_err());
    assert!(c.resolve_mapped_user(req(&a, x.clone())).await.is_err());
    assert!(
        c.resolve_mapped_user(req(d, request(&other)))
            .await
            .is_err()
    );
    assert!(
        c.resolve_mapped_user(req(
            d,
            MappedUserRequest {
                owner: "bob".into(),
                ..x.clone()
            }
        ))
        .await
        .is_err()
    );
    let m = call!(c, d, resolve_mapped_user, x.clone());
    assert_eq!(m.match_type, "provisioned");
    assert!(m.login.starts_with("codehub-"));
    assert_eq!(call!(c, d, resolve_mapped_user, x.clone()), m);
    let t = exchange(&x, &m.login);
    for invalid in [
        MappedTokenRequest {
            user_id: "u-2".into(),
            ..t.clone()
        },
        MappedTokenRequest {
            source_id: "src-2".into(),
            ..t.clone()
        },
        MappedTokenRequest {
            login: "bob".into(),
            ..t.clone()
        },
        MappedTokenRequest {
            repo: other.clone(),
            ..t.clone()
        },
        MappedTokenRequest {
            scopes: vec!["identity:delegate".into()],
            ..t.clone()
        },
        MappedTokenRequest {
            scopes: vec!["members:write".into()],
            ..t.clone()
        },
        MappedTokenRequest {
            role: 1,
            ..t.clone()
        },
    ] {
        assert!(c.exchange_mapped_token(req(d, invalid)).await.is_err());
    }
    let mut keyed = req(d, t.clone());
    keyed
        .metadata_mut()
        .insert("idempotency-key", "private".parse().unwrap());
    assert!(c.exchange_mapped_token(keyed).await.is_err());
    let short = call!(c, d, exchange_mapped_token, t.clone());
    let u = &short.token;
    let identity = call!(c, u, get_token_identity, Empty {});
    assert!(!identity.service);
    assert_eq!(identity.login, m.login);
    assert_eq!(identity.scopes, t.scopes);
    let now = std::time::UNIX_EPOCH.elapsed().unwrap().as_secs() as i64;
    assert!(short.expires > now && short.expires <= now + 60);
    let target = Repo { repo: repo.clone() };
    assert_eq!(call!(c, u, get_repository, target.clone()).role, 3);
    assert!(
        c.get_repository(req(u, Repo { repo: other }))
            .await
            .is_err()
    );
    assert!(c.get_account_email(req(u, Empty {})).await.is_err());
    assert!(c.mint_token(req(u, spec)).await.is_err());
    assert!(
        c.read_code(req(
            u,
            CodeQuery {
                repo: repo.clone(),
                ..Default::default()
            }
        ))
        .await
        .is_err()
    );
    assert!(
        call!(c, &a, list_collaborators, target.clone())
            .grants
            .is_empty()
    );
    let issue = |token: &str| {
        let mut input = req(
            token,
            NewItem {
                repo: repo.clone(),
                title: "from the platform".into(),
                ..Default::default()
            },
        );
        input
            .metadata_mut()
            .insert("idempotency-key", "issue".parse().unwrap());
        input
    };
    let item = c.create_issue(issue(u)).await.unwrap().into_inner();
    assert_eq!(item.author, m.login);
    let another = call!(c, d, exchange_mapped_token, t.clone());
    let replay = c
        .create_issue(issue(&another.token))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(replay.number, item.number);
    let receipt = OperationReceiptQuery {
        method: "create_issue".into(),
        key: "issue".into(),
    };
    assert_eq!(
        call!(c, &another.token, get_operation_receipt, receipt.clone()).repo,
        repo
    );
    let reader = call!(
        c,
        d,
        exchange_mapped_token,
        MappedTokenRequest {
            role: 1,
            scopes: vec!["issues:read".into()],
            ..t.clone()
        }
    );
    assert!(
        c.get_operation_receipt(req(&reader.token, receipt))
            .await
            .is_err()
    );
    call!(
        c,
        &a,
        set_path_rule,
        PathRule {
            repo: repo.clone(),
            subject: m.login.clone(),
            pattern: "private".into(),
            action: "write".into(),
            effect: "deny".into(),
            ..Default::default()
        }
    );
    let change = FileChange {
        repo: repo.clone(),
        branch: "main".into(),
        path: "private".into(),
        content: b"content".to_vec(),
        message: "mapped commit".into(),
        ..Default::default()
    };
    assert!(c.commit_file(req(u, change.clone())).await.is_err());
    let created = call!(
        c,
        u,
        commit_file,
        FileChange {
            path: "allowed".into(),
            ..change.clone()
        }
    );
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: repo.clone(),
            require_mr: true,
            ..Default::default()
        }
    );
    let protected = FileChange {
        path: "next".into(),
        expected: created.oid,
        ..change
    };
    assert_eq!(
        c.commit_file(req(u, protected)).await.unwrap_err().code(),
        Code::FailedPrecondition
    );
    let unlink = MappedUserRequest {
        unlink: true,
        login: m.login.clone(),
        ..x.clone()
    };
    for _ in 0..2 {
        assert_eq!(
            call!(c, d, resolve_mapped_user, unlink.clone()).match_type,
            "unlinked"
        );
    }
    assert!(c.get_repository(req(u, target.clone())).await.is_err());
    assert!(c.exchange_mapped_token(req(d, t.clone())).await.is_err());
    assert_eq!(call!(c, d, resolve_mapped_user, x), m);
    assert!(c.get_repository(req(u, target.clone())).await.is_err());
    let renewed = call!(c, d, exchange_mapped_token, t);
    call!(c, &a, revoke_token, Key { id: platform.id });
    assert!(c.get_repository(req(&renewed.token, target)).await.is_err());
}

#[tokio::test]
async fn mapped_confirmation_is_unique_and_independent_of_native_access() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = repository(&mut c, &a, "existing").await;
    let platform = call!(c, &a, mint_token, delegation(&repo));
    let d = &platform.token;
    let mut x = request(&repo);
    x.email = "BOB@example.com".into();
    assert_eq!(
        c.resolve_mapped_user(req(d, x.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    x.login = "Bob".into();
    let m = call!(c, d, resolve_mapped_user, x.clone());
    assert_eq!(m.login, "bob");
    assert_eq!(m.match_type, "confirmed");
    for conflict in [
        MappedUserRequest {
            user_id: "u-2".into(),
            ..x.clone()
        },
        MappedUserRequest {
            login: "alice".into(),
            ..x.clone()
        },
        MappedUserRequest {
            unlink: true,
            login: "alice".into(),
            ..x.clone()
        },
    ] {
        assert!(c.resolve_mapped_user(req(d, conflict)).await.is_err());
    }
    let t = exchange(&x, &m.login);
    let scoped = call!(c, d, exchange_mapped_token, t.clone());
    let target = Repo { repo: repo.clone() };
    assert!(c.get_repository(req(&b, target.clone())).await.is_err());
    assert_eq!(
        call!(c, &scoped.token, get_repository, target.clone()).role,
        3
    );
    assert!(
        !call!(c, &b, list_tokens, Empty {})
            .tokens
            .iter()
            .any(|v| v.id == scoped.id)
    );
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: repo.clone(),
            login: "bob".into(),
            role: 1,
            ..Default::default()
        }
    );
    call!(
        c,
        d,
        resolve_mapped_user,
        MappedUserRequest {
            unlink: true,
            ..x.clone()
        }
    );
    assert_eq!(call!(c, &b, get_repository, target.clone()).role, 1);
    assert!(
        c.get_repository(req(&scoped.token, target.clone()))
            .await
            .is_err()
    );
    call!(c, d, resolve_mapped_user, x.clone());
    let scoped = call!(c, d, exchange_mapped_token, t.clone());
    call!(
        c,
        &a,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    assert!(c.resolve_mapped_user(req(d, x)).await.is_err());
    assert!(c.exchange_mapped_token(req(d, t)).await.is_err());
    assert!(c.get_repository(req(&scoped.token, target)).await.is_err());
}

#[tokio::test]
async fn mapped_backup_rotation_and_rename() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let dir = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    fs::create_dir(&dir).unwrap();
    let (server, mut c, _) = launch_configured(&root, false, 0, 0, Some(&dir)).await;
    let a = activate(&mut c).await;
    let org = call!(
        c,
        &a,
        create_organization,
        Org {
            name: "original".into(),
            ..Default::default()
        }
    );
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "orgproject".into(),
            owner: org.name.clone(),
            ..Default::default()
        }
    )
    .id;
    let platform = call!(c, &a, mint_token, delegation(&repo));
    let mut x = request(&repo);
    x.owner = org.name.clone();
    let m = call!(c, &platform.token, resolve_mapped_user, x.clone());
    let first = call!(
        c,
        &platform.token,
        exchange_mapped_token,
        exchange(&x, &m.login)
    );
    let next = call!(
        c,
        &a,
        prepare_service_token_rotation,
        ServiceTokenRequest {
            id: platform.id,
            ttl: 3600
        }
    );
    call!(c, &a, rotate_service_token, next.rotation.unwrap());
    assert!(
        c.get_token_identity(req(&first.token, Empty {}))
            .await
            .is_err()
    );
    assert_eq!(call!(c, &next.token, resolve_mapped_user, x.clone()), m);
    call!(
        c,
        &a,
        rename_organization,
        OrgRename {
            org: org.name,
            name: "renamed".into()
        }
    );
    assert!(
        c.resolve_mapped_user(req(&next.token, x.clone()))
            .await
            .is_err()
    );
    x.owner = "renamed".into();
    assert_eq!(call!(c, &next.token, resolve_mapped_user, x.clone()), m);
    let short = call!(
        c,
        &next.token,
        exchange_mapped_token,
        exchange(&x, &m.login)
    );
    call!(
        c,
        &a,
        create_backup,
        BackupRequest {
            name: "point".into()
        }
    );
    let point = dir.join("point");
    let db = rusqlite::Connection::open(point.join("meta.db")).unwrap();
    for table in ["mapped_users", "provisioned_users"] {
        assert_eq!(
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM tokens WHERE id LIKE 'mapped:%'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM mapped_tokens", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    drop(db);
    drop(c);
    drop(server);
    let mut restore = Command::new(SERVER);
    restored_database(&mut restore);
    assert!(
        restore
            .env("OPENGIT_DATA", &dest)
            .env("OPENGIT_RECOVERY_TOKEN", SECRET)
            .arg("restore")
            .arg(point)
            .status()
            .unwrap()
            .success()
    );
    let (_server, mut c) = start(&dest).await;
    assert!(
        c.get_token_identity(req(&short.token, Empty {}))
            .await
            .is_err()
    );
    assert!(
        c.get_token_identity(req(&next.token, Empty {}))
            .await
            .is_err()
    );
    let replacement = call!(c, SECRET, mint_token, delegation(&repo));
    assert_eq!(
        call!(c, &replacement.token, resolve_mapped_user, x.clone()),
        m
    );
    let scoped = call!(
        c,
        &replacement.token,
        exchange_mapped_token,
        exchange(&x, &m.login)
    );
    assert_eq!(
        call!(c, &scoped.token, get_token_identity, Empty {}).login,
        m.login
    );
}
