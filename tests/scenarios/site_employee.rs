// [INPUT]: 临时回环服务、站点管理凭据、受管工号及已验证的邮箱
// [OUTPUT]: 工号自动绑定、双重命中与冲突、停用拒绝、人工确认和重复解析的回归
// [POS]: 不创建仓库。仅在停机的临时测试卷中准备邮箱验证记录
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn subject(user: &str, employee: &str, email: &str) -> SiteUserRequest {
    SiteUserRequest {
        user_id: user.into(),
        employee_id: employee.into(),
        email: email.into(),
        ..Default::default()
    }
}

async fn setup(c: &mut Client) -> (String, String) {
    let admin = activate(c).await;
    invite(c, &admin).await;
    let manager = call!(
        c,
        &admin,
        mint_token,
        TokenSpec {
            name: "codehub".into(),
            service: true,
            role: 1,
            scopes: vec!["site:manage".into(), "code:read".into()],
            ..Default::default()
        }
    );
    let integration = call!(c, &manager.token, get_site_integration, Empty {});
    assert!(integration.employee_id_matching);
    (admin, manager.token)
}

async fn mappings(c: &mut Client, site: &str) -> Vec<SiteUser> {
    call!(c, site, list_site_user_mappings, SiteUserQuery::default()).users
}

// 激活和邀请产生的账号默认已启用，但只有完成当前邮箱的验证动作才允许邮箱自动匹配。
async fn verified_email(root: &Path) {
    let sql = "INSERT INTO account_email_actions
               (digest,login,kind,email,sealed,expires_at,created_at,consumed_at)
               VALUES('verified-bob','bob','verify','bob@example.com','',10,1,2)";
    if root.join("postgres.id").exists() {
        let (db, connection) = tokio_postgres::connect(
            &env::var("OPENGIT_DATABASE_URL").unwrap(),
            tokio_postgres::NoTls,
        )
        .await
        .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let volume: String = db
            .query_one("SELECT value FROM settings WHERE key='volume'", &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(
            volume,
            fs::read_to_string(root.join("postgres.id")).unwrap()
        );
        db.batch_execute(sql).await.unwrap();
    } else {
        rusqlite::Connection::open(root.join("meta.db"))
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }
}

#[tokio::test]
async fn employee_id_matches_login_and_rejects_claims_on_another_binding() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let (admin, site) = setup(&mut c).await;
    for login in ["007", "7"] {
        let v = call!(
            c,
            &admin,
            invite,
            Login {
                login: login.into()
            }
        );
        c.accept_invite(Signup {
            login: v.id,
            email: format!("{login}@example.org"),
            secret: v.token,
        })
        .await
        .unwrap();
    }
    let before = call!(c, &admin, list_users, Page::default());
    let x = subject("staff", "  BoB  ", "");
    assert!(c.resolve_site_user(req(&admin, x.clone())).await.is_err());
    let first = call!(c, &site, resolve_site_user, x);
    assert_eq!(first.login, "bob");
    assert_eq!(first.match_type, "employee_id");
    assert_eq!(
        call!(c, &site, resolve_site_user, subject("staff", "7", "")),
        first
    );
    let taken = subject("intruder", "bob", "");
    assert_eq!(
        c.resolve_site_user(req(&site, taken))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    assert_eq!(mappings(&mut c, &site).await, [first]);
    let numeric = call!(
        c,
        &site,
        resolve_site_user,
        subject("numeric", "007", "other@example.com")
    );
    assert_eq!(numeric.login, "007");
    assert_eq!(numeric.match_type, "employee_id");
    let same_without_verification = call!(
        c,
        &site,
        resolve_site_user,
        subject("unverified", "7", "7@example.org")
    );
    assert_eq!(same_without_verification.login, "7");
    assert_eq!(same_without_verification.match_type, "employee_id");
    assert_eq!(call!(c, &admin, list_users, Page::default()), before);
}

#[tokio::test]
async fn email_and_employee_disagreement_requires_explicit_confirmation() {
    let root = tempfile::tempdir().unwrap();
    let (server, mut c) = start(root.path()).await;
    let (admin, site) = setup(&mut c).await;
    drop(c);
    drop(server);
    verified_email(root.path()).await;
    let (_server, mut c) = start(root.path()).await;
    let before = call!(c, &admin, list_users, Page::default());
    let conflicting = subject("external", "alice", "BOB@example.com");
    assert_eq!(
        c.resolve_site_user(req(&site, conflicting.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    assert!(mappings(&mut c, &site).await.is_empty());
    assert_eq!(call!(c, &admin, list_users, Page::default()), before);
    let ambiguous = SiteUserRequest {
        login: "alice".into(),
        ..subject("external", "bob", "")
    };
    assert_eq!(
        c.bind_site_user(req(&site, ambiguous))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    let confirmed = call!(
        c,
        &site,
        bind_site_user,
        SiteUserRequest {
            user_id: "external".into(),
            login: "alice".into(),
            ..Default::default()
        }
    );
    assert_eq!(confirmed.match_type, "confirmed");
    assert_eq!(call!(c, &site, resolve_site_user, conflicting), confirmed);
    let same = call!(
        c,
        &site,
        resolve_site_user,
        subject("both", "BOB", "bob@example.com")
    );
    assert_eq!(same.login, "bob");
    assert_eq!(same.match_type, "employee_id");
    let unlink = SiteUserRequest {
        user_id: same.user_id,
        login: same.login,
        ..Default::default()
    };
    call!(c, &site, unbind_site_user, unlink);
    let email_only = call!(
        c,
        &site,
        resolve_site_user,
        subject("both", "unknown", "BOB@example.com")
    );
    assert_eq!(email_only.login, "bob");
    assert_eq!(email_only.match_type, "email");
    assert_eq!(mappings(&mut c, &site).await.len(), 2);
    assert_eq!(call!(c, &admin, list_users, Page::default()), before);
}

#[tokio::test]
async fn employee_id_never_claims_a_disabled_user_or_organization() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let (admin, site) = setup(&mut c).await;
    call!(
        c,
        &admin,
        set_disabled,
        User {
            login: "bob".into(),
            disabled: true,
            ..Default::default()
        }
    );
    call!(
        c,
        &admin,
        create_organization,
        Org {
            name: "team".into(),
            ..Default::default()
        }
    );
    let before = call!(c, &admin, list_users, Page::default());
    assert_eq!(
        c.resolve_site_user(req(&site, subject("disabled", "BOB", "")))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert!(mappings(&mut c, &site).await.is_empty());
    assert_eq!(call!(c, &admin, list_users, Page::default()), before);
    let org = call!(c, &site, resolve_site_user, subject("employee", "team", ""));
    assert_eq!(org.match_type, "provisioned");
    assert!(org.login.starts_with("codehub-"));
}
