// [INPUT]: 独立回环实例、两个个人账号、站点服务凭据及平台用户
// [OUTPUT]: 站点能力探测、自动创建与重试、跨仓读写、真实操作作者、永久站点凭据、轮换、备份恢复与即时撤权验证
// [POS]: SQLite 和 PostgreSQL 共用真实 gRPC 服务，不访问外部实例
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn manager() -> TokenSpec {
    TokenSpec {
        name: "codehub".into(),
        service: true,
        role: 1,
        scopes: vec!["code:read".into(), "site:manage".into()],
        ..Default::default()
    }
}

fn request() -> SiteUserRequest {
    SiteUserRequest {
        user_id: "u-1".into(),
        display_name: "bob".into(),
        ..Default::default()
    }
}

fn exchange(repo: &str, m: &SiteUser) -> UserTokenRequest {
    UserTokenRequest {
        user_id: m.user_id.clone(),
        login: m.login.clone(),
        repo: repo.into(),
        owner: "alice".into(),
        role: 3,
        scopes: vec!["issues:write".into(), "code:write".into()],
    }
}

fn member(x: &UserTokenRequest, role: i64) -> SiteProjectMember {
    SiteProjectMember {
        user_id: x.user_id.clone(),
        login: x.login.clone(),
        repo: x.repo.clone(),
        owner: x.owner.clone(),
        role,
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
async fn site_provision_and_revoke() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let spec = TokenSpec {
        ttl: -1,
        ..manager()
    };
    let platform = call!(c, &a, mint_token, spec.clone());
    assert_eq!(platform.expires, 0);
    let d = &platform.token;
    let identity = call!(c, d, get_token_identity, Empty {});
    assert_eq!(identity.token_status, "active");
    assert_eq!(identity.token_expires, 0);
    for service in [false, true] {
        let invalid = TokenSpec {
            role: 1,
            ttl: -1,
            service,
            ..Default::default()
        };
        assert!(c.mint_token(req(&a, invalid)).await.is_err());
    }
    for (token, expected) in [(&a, false), (d, true)] {
        let caps = call!(c, token, get_capabilities, CapabilityQuery::default());
        assert_eq!(
            caps.capabilities.iter().any(|cap| cap == "site.manage"),
            expected
        );
    }
    let x = request();
    assert_eq!(call!(c, d, get_site_integration, Empty {}).id, "codehub");
    assert!(c.get_site_integration(req(&a, Empty {})).await.is_err());
    assert!(c.resolve_site_user(req(&a, x.clone())).await.is_err());
    let m = call!(c, d, resolve_site_user, x.clone());
    assert_eq!(call!(c, d, resolve_site_user, x.clone()), m);
    assert_eq!(m.match_type, "provisioned");
    assert!(m.login.starts_with("codehub-"));
    let repo = repository(&mut c, &a, "project").await;
    let other = repository(&mut c, &a, "other").await;
    for invalid in [
        TokenSpec {
            ttl: -2,
            ..spec.clone()
        },
        TokenSpec {
            service: false,
            ..spec.clone()
        },
        TokenSpec {
            role: 5,
            ..spec.clone()
        },
        TokenSpec {
            repo: repo.clone(),
            ..spec.clone()
        },
        TokenSpec {
            scopes: vec!["site:manage".into()],
            ..spec.clone()
        },
    ] {
        assert!(c.mint_token(req(&a, invalid)).await.is_err());
    }
    let owned = repository(&mut c, &b, "personal").await;
    assert!(c.mint_token(req(&b, spec.clone())).await.is_err());
    let t = exchange(&repo, &m);
    assert!(c.exchange_user_token(req(d, t.clone())).await.is_err());
    let unauthorized = SiteProjectMember {
        repo: owned,
        owner: "bob".into(),
        ..member(&t, 3)
    };
    assert!(c.sync_project_member(req(d, unauthorized)).await.is_err());
    call!(c, d, sync_project_member, member(&t, 3));
    let other_site = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            name: "different".into(),
            ..manager()
        }
    );
    assert!(
        c.exchange_user_token(req(&other_site.token, t.clone()))
            .await
            .is_err()
    );
    assert!(
        call!(
            c,
            &other_site.token,
            list_site_user_mappings,
            SiteUserQuery::default()
        )
        .users
        .is_empty()
    );
    for invalid in [
        UserTokenRequest {
            user_id: "u-2".into(),
            ..t.clone()
        },
        UserTokenRequest {
            owner: "bob".into(),
            ..t.clone()
        },
        UserTokenRequest {
            login: "bob".into(),
            ..t.clone()
        },
        UserTokenRequest {
            repo: other.clone(),
            ..t.clone()
        },
        UserTokenRequest {
            scopes: vec!["site:manage".into()],
            ..t.clone()
        },
        UserTokenRequest {
            scopes: vec!["members:write".into()],
            ..t.clone()
        },
        UserTokenRequest {
            role: 1,
            ..t.clone()
        },
    ] {
        assert!(c.exchange_user_token(req(d, invalid)).await.is_err());
    }
    let mut keyed = req(d, t.clone());
    keyed
        .metadata_mut()
        .insert("idempotency-key", "private".parse().unwrap());
    assert!(c.exchange_user_token(keyed).await.is_err());
    let short = call!(c, d, exchange_user_token, t.clone());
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
    assert_eq!(
        call!(c, &a, list_collaborators, target.clone()).grants[0].login,
        m.login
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
    assert!(c.create_issue(issue(d)).await.is_err());
    let item = c.create_issue(issue(u)).await.unwrap().into_inner();
    assert_eq!(item.author, m.login);
    let another = call!(c, d, exchange_user_token, t.clone());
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
        exchange_user_token,
        UserTokenRequest {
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
    let unlink = SiteUserRequest {
        login: m.login.clone(),
        ..x.clone()
    };
    for _ in 0..2 {
        assert_eq!(
            call!(c, d, unbind_site_user, unlink.clone()).match_type,
            "unlinked"
        );
    }
    assert!(c.get_repository(req(u, target.clone())).await.is_err());
    assert!(c.exchange_user_token(req(d, t.clone())).await.is_err());
    assert_eq!(call!(c, d, resolve_site_user, x), m);
    assert!(c.get_repository(req(u, target.clone())).await.is_err());
    assert!(c.exchange_user_token(req(d, t.clone())).await.is_err());
    call!(c, d, sync_project_member, member(&t, 3));
    let renewed = call!(c, d, exchange_user_token, t);
    call!(c, &a, revoke_token, Key { id: platform.id });
    assert!(c.get_repository(req(&renewed.token, target)).await.is_err());
}

#[tokio::test]
async fn site_confirmation_is_unique_and_independent_of_native_access() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = repository(&mut c, &a, "existing").await;
    let platform = call!(c, &a, mint_token, manager());
    let d = &platform.token;
    let mut x = request();
    x.email = "BOB@example.com".into();
    assert_eq!(
        c.resolve_site_user(req(d, x.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    x.login = "Bob".into();
    x.email.clear();
    let m = call!(c, d, bind_site_user, x.clone());
    assert_eq!(m.login, "bob");
    assert_eq!(m.match_type, "confirmed");
    for conflict in [
        SiteUserRequest {
            user_id: "u-2".into(),
            ..x.clone()
        },
        SiteUserRequest {
            login: "alice".into(),
            ..x.clone()
        },
    ] {
        assert!(c.bind_site_user(req(d, conflict)).await.is_err());
    }
    let t = exchange(&repo, &m);
    assert!(c.exchange_user_token(req(d, t.clone())).await.is_err());
    call!(c, d, sync_project_member, member(&t, 3));
    let scoped = call!(c, d, exchange_user_token, t.clone());
    let target = Repo { repo: repo.clone() };
    assert!(c.get_repository(req(&b, target.clone())).await.is_err());
    let other = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            name: "another-site".into(),
            ..manager()
        }
    );
    call!(c, &other.token, bind_site_user, x.clone());
    assert!(
        c.exchange_user_token(req(&other.token, t.clone()))
            .await
            .is_err()
    );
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
    assert_eq!(call!(c, &b, get_repository, target.clone()).role, 1);
    call!(c, d, unbind_site_user, SiteUserRequest { ..x.clone() });
    assert_eq!(call!(c, &b, get_repository, target.clone()).role, 1);
    assert!(
        c.get_repository(req(&scoped.token, target.clone()))
            .await
            .is_err()
    );
    call!(c, d, bind_site_user, x.clone());
    call!(c, d, sync_project_member, member(&t, 3));
    let scoped = call!(c, d, exchange_user_token, t.clone());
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
    assert!(c.bind_site_user(req(d, x)).await.is_err());
    assert!(c.exchange_user_token(req(d, t)).await.is_err());
    assert!(c.get_repository(req(&scoped.token, target)).await.is_err());
}

#[tokio::test]
async fn site_backup_rotation_and_rename() {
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
    let mut limited = manager();
    limited.ttl = 30;
    let platform = call!(c, &a, mint_token, limited);
    let x = request();
    let m = call!(c, &platform.token, resolve_site_user, x.clone());
    let mut t = exchange(&repo, &m);
    t.owner = org.name.clone();
    call!(c, &platform.token, sync_project_member, member(&t, 3));
    assert!(platform.expires > 0);
    let first = call!(c, &platform.token, exchange_user_token, t.clone());
    assert_eq!(first.expires, platform.expires);
    let next = call!(
        c,
        &a,
        prepare_service_token_rotation,
        ServiceTokenRequest {
            id: platform.id,
            ttl: -1
        }
    );
    assert_eq!(next.expires, 0);
    call!(c, &a, rotate_service_token, next.rotation.unwrap());
    assert!(
        c.get_token_identity(req(&first.token, Empty {}))
            .await
            .is_err()
    );
    assert_eq!(call!(c, &next.token, resolve_site_user, x.clone()), m);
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
        c.exchange_user_token(req(&next.token, t.clone()))
            .await
            .is_err()
    );
    t.owner = "renamed".into();
    assert_eq!(call!(c, &next.token, resolve_site_user, x.clone()), m);
    let short = call!(c, &next.token, exchange_user_token, t.clone());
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
    for table in [
        "site_integrations",
        "site_user_mappings",
        "site_accounts",
        "site_project_members",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM tokens WHERE id LIKE 'site:%'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM site_user_tokens", [], |r| r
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
    let replacement = call!(c, SECRET, mint_token, manager());
    assert_eq!(
        call!(c, &replacement.token, resolve_site_user, x.clone()),
        m
    );
    let scoped = call!(c, &replacement.token, exchange_user_token, t.clone());
    assert_eq!(
        call!(c, &scoped.token, get_token_identity, Empty {}).login,
        m.login
    );
}

#[tokio::test]
async fn site_cross_repo_git_membership_and_create() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let admin = activate(&mut c).await;
    let manager = call!(c, &admin, mint_token, manager()).token;
    let x = request();
    let user = call!(c, &manager, resolve_site_user, x.clone());
    let second = call!(
        c,
        &manager,
        resolve_site_user,
        SiteUserRequest {
            user_id: "u-2".into(),
            ..x.clone()
        }
    );
    let page = call!(
        c,
        &manager,
        list_site_user_mappings,
        SiteUserQuery {
            limit: 1,
            ..Default::default()
        }
    );
    assert_eq!(page.users, std::slice::from_ref(&user));
    assert_eq!(page.next_cursor, "u-1");
    let rest = call!(
        c,
        &manager,
        list_site_user_mappings,
        SiteUserQuery {
            after: page.next_cursor,
            limit: 1
        }
    );
    assert_eq!(rest.users, std::slice::from_ref(&second));
    assert!(rest.next_cursor.is_empty());

    let new = UserTokenRequest {
        owner: user.login.clone(),
        scopes: vec!["repository:create".into()],
        role: 5,
        ..exchange("", &user)
    };
    let create = call!(c, &manager, exchange_user_token, new.clone());
    assert!(
        c.exchange_user_token(req(
            &manager,
            UserTokenRequest {
                owner: "alice".into(),
                ..new
            }
        ))
        .await
        .is_err()
    );
    assert!(
        c.create_repository(req(
            &create.token,
            NewRepo {
                owner: "alice".into(),
                name: "wrong".into(),
                ..Default::default()
            }
        ))
        .await
        .is_err()
    );
    let private = repository(&mut c, &create.token, "created").await;
    let selected = Repo {
        repo: private.clone(),
    };
    assert_eq!(call!(c, &manager, get_repository, selected.clone()).role, 1);
    let project = SiteProjectMember {
        owner: user.login.clone(),
        ..member(&exchange(&private, &second), 3)
    };
    call!(c, &manager, sync_project_member, project);
    let shared = call!(
        c,
        &manager,
        exchange_user_token,
        UserTokenRequest {
            owner: user.login.clone(),
            ..exchange(&private, &second)
        }
    );
    assert_eq!(call!(c, &shared.token, get_repository, selected).role, 3);
    assert!(
        c.get_repository(req(
            &create.token,
            Repo {
                repo: private.clone()
            }
        ))
        .await
        .is_err()
    );
    let owner_request = UserTokenRequest {
        owner: user.login.clone(),
        ..exchange(&private, &user)
    };
    // 账号虽然是仓库所有者，CodeHub 必须先授权，读权限也不能换写凭据。
    assert!(
        c.exchange_user_token(req(&manager, owner_request.clone()))
            .await
            .is_err()
    );
    call!(c, &manager, sync_project_member, member(&owner_request, 1));
    assert!(
        c.exchange_user_token(req(&manager, owner_request.clone()))
            .await
            .is_err()
    );
    call!(c, &manager, sync_project_member, member(&owner_request, 3));
    let owned = call!(c, &manager, exchange_user_token, owner_request);
    assert_eq!(
        call!(c, &owned.token, get_repository, Repo { repo: private }).owner,
        user.login
    );
    let write = repository(&mut c, &admin, "write").await;
    let read = repository(&mut c, &admin, "read").await;
    let denied = repository(&mut c, &admin, "denied").await;
    let a = UserTokenRequest {
        scopes: vec!["code:read".into(), "code:write".into()],
        ..exchange(&write, &user)
    };
    let b = UserTokenRequest {
        role: 1,
        scopes: vec!["code:read".into()],
        ..exchange(&read, &user)
    };
    for request in [member(&a, 3), member(&b, 1), member(&a, 3)] {
        call!(c, &manager, sync_project_member, request);
    }
    let writer = call!(c, &manager, exchange_user_token, a.clone()).token;
    let reader = call!(c, &manager, exchange_user_token, b.clone()).token;
    assert!(
        c.exchange_user_token(req(
            &manager,
            UserTokenRequest {
                scopes: vec!["issues:write".into()],
                ..b.clone()
            }
        ))
        .await
        .is_err()
    );
    assert!(
        c.exchange_user_token(req(&manager, exchange(&read, &user)))
            .await
            .is_err()
    );
    assert!(
        c.exchange_user_token(req(
            &manager,
            UserTokenRequest {
                repo: denied,
                ..b.clone()
            }
        ))
        .await
        .is_err()
    );
    assert_eq!(
        call!(c, &reader, get_repository, Repo { repo: read.clone() }).role,
        1
    );
    let host = &server.1;
    let url = format!("opengit://{host}/alice/write");
    let read_url = format!("opengit://{host}/alice/read");
    let g = |token: &str, args: &[&str], success| git(root, host, token, args, success);
    g(&writer, &["init", "-b", "main", "src"], true);
    fs::write(root.join("src/file"), "site").unwrap();
    g(&writer, &["-C", "src", "add", "."], true);
    g(&writer, &["-C", "src", "commit", "-m", "first"], true);
    g(&writer, &["-C", "src", "push", &url, "main"], true);
    g(&reader, &["-C", "src", "push", &read_url, "main"], false);
    g(&writer, &["clone", &url, "dst"], true);
    assert_eq!(fs::read(root.join("dst/file")).unwrap(), b"site");
    g(&reader, &["ls-remote", &read_url], true);
    g(&reader, &["ls-remote", &url], false);
    g(&manager, &["ls-remote", &url], false);
    call!(c, &manager, sync_project_member, member(&a, 0));
    g(&writer, &["ls-remote", &url], false);
    assert!(c.exchange_user_token(req(&manager, a)).await.is_err());
    assert_eq!(call!(c, &manager, resolve_site_user, x), user);
    assert_eq!(
        call!(c, &reader, get_repository, Repo { repo: read }).role,
        1
    );
}
