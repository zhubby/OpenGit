// [INPUT]: 临时 SQLite 实例、实例管理员、密码账号和仅有令牌的既有账号
// [OUTPUT]: 用户管理权限、登录与令牌撤销、删除事务回滚及历史身份保护回归
// [POS]: 通过真实事务和身份解析核对管理员写入，不连接外部实例
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use tonic::Code;

fn fixture(root: &Path) -> R<Connection> {
    fs::create_dir(root.join("pending"))?;
    let mut db = Connection::local(root)?;
    crate::migrations::prepare(root, &mut db, Some(id()))?;
    db.execute_batch(
        "INSERT INTO principals(name,kind,admin) VALUES('alice','user',TRUE);
         UPDATE registration_settings SET mode='closed';",
    )?;
    Ok(db)
}

fn admin<'a>(db: &'a Connection, root: &'a Path) -> R<Ctx<'a>> {
    Ok(Ctx {
        user: "alice".into(),
        cap: 5,
        admin: true,
        ..auth(db, root, "")?
    })
}

fn create() -> AdminCreateUserRequest {
    AdminCreateUserRequest {
        login: "Bob".into(),
        email: "Bob@Example.org".into(),
        password: "admin-test-password".into(),
        admin: false,
    }
}

fn user(login: &str, disabled: bool) -> User {
    User {
        login: login.into(),
        disabled,
        ..Default::default()
    }
}

fn role(login: &str, admin: bool) -> AdminUserRole {
    AdminUserRole {
        login: login.into(),
        admin: Some(admin),
    }
}

fn login(name: &str) -> Login {
    Login { login: name.into() }
}

fn sign_in(c: &Ctx) -> R<String> {
    let credentials = PasswordCredentials {
        login: "bob@example.org".into(),
        password: create().password,
        ..Default::default()
    };
    Ok(hash(passwords::password_login(c, credentials)?.token))
}

fn expect_code<T>(result: R<T>, code: Code) {
    let err = status(result.err().expect("expected rejection"));
    assert_eq!(err.code(), code, "{err}");
}

#[test]
fn only_complete_admin_can_manage_other_users() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let c = admin(&db, root.path())?;
    for restricted in [
        Ctx {
            admin: false,
            ..admin(&db, root.path())?
        },
        Ctx {
            service: true,
            ..admin(&db, root.path())?
        },
        Ctx {
            scope: "one".into(),
            ..admin(&db, root.path())?
        },
        Ctx {
            permissions: vec!["members:write".into()],
            ..admin(&db, root.path())?
        },
    ] {
        expect_code(
            admin_create_user(&restricted, create()),
            Code::PermissionDenied,
        );
        expect_code(
            set_disabled(&restricted, user("bob", true)),
            Code::PermissionDenied,
        );
        expect_code(
            admin_set_user_role(&restricted, role("bob", true)),
            Code::PermissionDenied,
        );
        expect_code(
            admin_delete_user(&restricted, login("bob")),
            Code::PermissionDenied,
        );
    }
    expect_code(
        set_disabled(&c, user("ALIce", true)),
        Code::PermissionDenied,
    );
    expect_code(
        admin_set_user_role(&c, role("ALIce", false)),
        Code::PermissionDenied,
    );
    expect_code(
        admin_delete_user(&c, login("ALIce")),
        Code::PermissionDenied,
    );
    expect_code(
        admin_set_user_role(
            &c,
            AdminUserRole {
                login: "bob".into(),
                admin: None,
            },
        ),
        Code::InvalidArgument,
    );
    expect_code(
        admin_create_user(
            &c,
            AdminCreateUserRequest {
                password: "short".into(),
                ..create()
            },
        ),
        Code::InvalidArgument,
    );
    Ok(())
}

#[test]
fn admin_creation_ignores_public_registration_and_never_issues_a_token() -> R<()> {
    let root = tempfile::tempdir()?;
    let mut db = fixture(root.path())?;
    let c = admin(&db, root.path())?;
    expect_code(
        crate::registration::public_allowed(&c),
        Code::FailedPrecondition,
    );
    identity::invite(&c, login("bob"))?;
    assert!(
        admin_create_user(
            &c,
            AdminCreateUserRequest {
                admin: true,
                ..create()
            }
        )?
        .admin
    );
    assert!(!db.query_row(
        "SELECT EXISTS(SELECT 1 FROM tokens UNION ALL SELECT 1 FROM invitations)",
        [],
        |r| r.get::<_, bool>(0)
    )?);
    let token = sign_in(&c)?;
    assert!(auth(&db, root.path(), &token)?.admin);
    expect_code(admin_create_user(&c, create()), Code::AlreadyExists);
    drop(c);
    for (email, code) in [
        ("bad", Code::InvalidArgument),
        ("bob@example.org", Code::AlreadyExists),
    ] {
        let tx = db.transaction()?;
        expect_code(
            admin_create_user(
                &admin(&tx, root.path())?,
                AdminCreateUserRequest {
                    login: "someone".into(),
                    email: email.into(),
                    ..create()
                },
            ),
            code,
        );
    }
    let c = admin(&db, root.path())?;
    expect_code(
        identity::profile(&c, user("someone", false)),
        Code::NotFound,
    );
    let audit = db.rows("SELECT detail FROM events", [], |r| r.get::<_, String>(0))?;
    assert!(audit.iter().all(|detail| detail == "bob"));
    Ok(())
}

#[test]
fn role_and_status_changes_invalidate_credentials_and_deletion_reserves_login() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let c = admin(&db, root.path())?;
    assert_eq!(admin_create_user(&c, create())?, user("bob", false));
    let original = sign_in(&c)?;
    assert!(!auth(&db, root.path(), &original)?.admin);
    assert!(admin_set_user_role(&c, role("BOB", true))?.admin);
    expect_code(auth(&db, root.path(), &original), Code::Unauthenticated);
    let elevated = sign_in(&c)?;
    assert!(auth(&db, root.path(), &elevated)?.admin);
    assert!(!admin_set_user_role(&c, role("bob", false))?.admin);
    expect_code(auth(&db, root.path(), &elevated), Code::Unauthenticated);
    let regular = sign_in(&c)?;
    assert!(!auth(&db, root.path(), &regular)?.admin);
    db.execute_batch(
        "INSERT INTO ssh_keys VALUES('one','bob','fingerprint','title','public',0);
         INSERT INTO two_factor_challenges VALUES('challenge','bob',1,2,0,0);
         INSERT INTO account_email_actions(digest,login,kind,email,sealed,expires_at,created_at)
         VALUES('digest','bob','reset','bob@example.org','',1,0);",
    )?;
    set_disabled(&c, user("BOB", true))?;
    expect_code(auth(&db, root.path(), &regular), Code::Unauthenticated);
    expect_code(sign_in(&c), Code::Unauthenticated);
    set_disabled(&c, user("bob", false))?;
    expect_code(auth(&db, root.path(), &regular), Code::Unauthenticated);
    let fresh = sign_in(&c)?;
    db.execute_batch(
        "INSERT INTO user_profiles(login,bio) VALUES('bob','private');
         INSERT INTO email_preferences(login,email,enabled,verified) VALUES('bob','bob@example.org',TRUE,TRUE);
         INSERT INTO mail_deliveries(login,event,retry_at) VALUES('bob',0,0);
         INSERT INTO principals(name,kind) VALUES('team','org');
         INSERT INTO members VALUES('team','alice','','owner'),('team','bob','','member');
         INSERT INTO repos(id,owner,name,body) VALUES('repo','alice','main','{}');
         INSERT INTO grants VALUES('repo','bob','',5);"
    )?;
    let repository = Repository {
        id: "repo".into(),
        owner: "alice".into(),
        name: "main".into(),
        ..Default::default()
    };
    db.execute(
        "UPDATE repos SET body=? WHERE id='repo'",
        [&encode(&repository)?],
    )?;
    admin_delete_user(&c, login("BoB"))?;
    expect_code(auth(&db, root.path(), &fresh), Code::Unauthenticated);
    expect_code(sign_in(&c), Code::Unauthenticated);
    expect_code(identity::profile(&c, user("bob", false)), Code::NotFound);
    assert_eq!(identity::list_users(&c, Page::default())?.users.len(), 1);
    expect_code(set_disabled(&c, user("bob", false)), Code::NotFound);
    expect_code(admin_set_user_role(&c, role("bob", true)), Code::NotFound);
    expect_code(admin_create_user(&c, create()), Code::AlreadyExists);
    expect_code(
        crate::repos::transfer_repository(
            &c,
            Transfer {
                repo: repository.id,
                owner: "bob".into(),
                accept: false,
            },
        ),
        Code::NotFound,
    );
    for table in [
        "account_emails",
        "tokens",
        "ssh_keys",
        "passwords",
        "two_factor_challenges",
        "account_email_actions",
        "user_profiles",
        "email_preferences",
        "mail_deliveries",
        "members",
        "grants",
    ] {
        let count: i64 = db.query_row(
            &format!("SELECT count(*) FROM {table} WHERE login='bob'"),
            [],
            |r| r.get(0),
        )?;
        assert_eq!(count, 0, "{table}");
    }
    admin_create_user(
        &c,
        AdminCreateUserRequest {
            login: "new-user".into(),
            ..create()
        },
    )?;
    assert_eq!(auth(&db, root.path(), &sign_in(&c)?)?.user, "new-user");
    Ok(())
}

#[test]
fn ownership_and_mapping_checks_rollback_deletion() -> R<()> {
    let root = tempfile::tempdir()?;
    let mut db = fixture(root.path())?;
    let c = admin(&db, root.path())?;
    admin_create_user(&c, create())?;
    let token = sign_in(&c)?;
    drop(c);
    for (setup, reason) in [
        (
            "INSERT INTO repos(id,owner,name,body) VALUES('r','bob','repo','{}')",
            "user owns repositories",
        ),
        (
            "INSERT INTO repos(id,owner,name,body) VALUES('r','alice','repo','{\"transfer_to\":\"bob\"}')",
            "user has pending repository transfers",
        ),
        (
            "INSERT INTO projects(id,seq,owner,name,created,updated) VALUES('p',1,'bob','board',0,0)",
            "user owns projects",
        ),
        (
            "INSERT INTO site_integrations VALUES('site');
          INSERT INTO site_user_mappings VALUES('mapping','site','1','bob','confirmed')",
            "user has site mappings",
        ),
        (
            "INSERT INTO principals(name,kind) VALUES('team','org');
          INSERT INTO members VALUES('team','bob','','owner')",
            "last owner",
        ),
    ] {
        {
            let tx = db.transaction()?;
            tx.execute_batch(setup)?;
            let c = admin(&tx, root.path())?;
            let err = status(admin_delete_user(&c, login("bob")).unwrap_err());
            assert_eq!(err.code(), Code::FailedPrecondition);
            assert_eq!(err.message(), reason);
        }
        assert_eq!(auth(&db, root.path(), &token)?.user, "bob");
        assert_eq!(
            identity::profile(&admin(&db, root.path())?, user("bob", false))?,
            user("bob", false)
        );
    }
    Ok(())
}

#[test]
fn token_only_accounts_cannot_inherit_admin_and_demotion_preserves_personal_access() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let c = admin(&db, root.path())?;
    let token = hash(identity::register(&c, "bob", "bob@example.org", true)?.token);
    let elevated = auth(&db, root.path(), &token)?;
    assert!(elevated.admin);
    let service = hash(
        identity::mint_token(
            &elevated,
            TokenSpec {
                role: 5,
                service: true,
                ..Default::default()
            },
        )?
        .token,
    );
    admin_set_user_role(&c, role("bob", false))?;
    assert!(!auth(&db, root.path(), &token)?.admin);
    expect_code(auth(&db, root.path(), &service), Code::Unauthenticated);
    expect_code(
        admin_set_user_role(&c, role("bob", true)),
        Code::FailedPrecondition,
    );
    Ok(())
}
