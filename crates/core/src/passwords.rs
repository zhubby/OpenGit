// [INPUT]: 账号密码、用户身份、密码派生记录与个人令牌
// [OUTPUT]: 带邮箱注册、两个登录入口共享账号限频、待验证注册核对、本人改密及一次性初始管理员
// [POS]: 管理员登录保留配置恢复通道，阻塞事务中复用 ring PBKDF2，失败请求的限流状态独立于事务
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use ring::{pbkdf2, rand::SecureRandom};
use std::num::NonZeroU32;

const ROUNDS: u32 = 600_000;

pub(crate) fn validate(value: &str) -> R<()> {
    ensure!(
        (8..=256).contains(&value.len()),
        bad("password must contain 8 to 256 UTF-8 bytes")
    );
    Ok(())
}

pub(crate) fn save_password(db: &Connection, login: &str, value: &str) -> R<()> {
    let mut salt = [0_u8; 16];
    ring::rand::SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| anyhow::anyhow!("password salt unavailable"))?;
    let mut digest = [0_u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(ROUNDS).unwrap(),
        &salt,
        value.as_bytes(),
        &mut digest,
    );
    db.execute(
        "INSERT INTO passwords(login,salt,digest,rounds,updated) VALUES(?,?,?,?,?) ON CONFLICT(login) DO UPDATE SET salt=excluded.salt,digest=excluded.digest,rounds=excluded.rounds,updated=excluded.updated",
        params![login, hex::encode(salt), hex::encode(digest), i64::from(ROUNDS), now()],
    )?;
    Ok(())
}

pub(crate) fn verify(c: &Ctx, login: &str, value: &str) -> R<()> {
    count(c, login)?;
    verify_password(c, login, value, true)
}

pub(crate) fn verify_pending(c: &Ctx, login: &str, value: &str) -> R<()> {
    count(c, login)?;
    verify_password(c, login, value, false)
}

// 补发仅允许待验证的账号。两条路径都必须核对密码和停用状态。
fn verify_password(c: &Ctx, login: &str, value: &str, require_verified: bool) -> R<()> {
    ensure!(!value.is_empty() && value.len() <= 256, unauth());
    let stored =
        c.db.query_row(
            "SELECT p.salt,p.digest,p.rounds,u.disabled,coalesce(e.verified OR e.placeholder,TRUE)
         FROM passwords p JOIN principals u ON u.name=p.login
         LEFT JOIN account_emails e ON e.login=p.login WHERE p.login=? AND u.kind='user'",
            [&login],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, bool>(4)?,
                ))
            },
        )
        .optional()?;
    // 不存在与禁用账号也执行一次派生，不提供账号枚举的快速路径。
    let (salt, digest, rounds, enabled) = match stored {
        Some((salt, digest, rounds, disabled, verified)) => {
            let rounds = u32::try_from(rounds)?;
            ensure!(
                (ROUNDS..=2_000_000).contains(&rounds),
                "invalid password parameters"
            );
            (
                hex::decode(salt)?,
                hex::decode(digest)?,
                rounds,
                !disabled && verified == require_verified,
            )
        }
        None => (vec![0; 16], vec![0; 32], ROUNDS, false),
    };
    ensure!(
        salt.len() == 16 && digest.len() == 32,
        "invalid password record"
    );
    let valid = pbkdf2::verify(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(rounds).unwrap(),
        &salt,
        value.as_bytes(),
        &digest,
    )
    .is_ok();
    ensure!(valid && enabled, unauth());
    Ok(())
}

fn count(c: &Ctx, login: &str) -> R<()> {
    if let Some(app) = c.app {
        app.limits
            .count_auth(format!("password:{}", hash(login)), 10)?;
    }
    Ok(())
}

pub fn register(c: &Ctx, x: PasswordCredentials) -> R<Credential> {
    crate::registration::public_allowed(c)?;
    let login = name(&x.login)?;
    validate(&x.password)?;
    ensure!(
        !c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM principals WHERE name=?)",
            [&login],
            |r| r.get::<_, bool>(0)
        )?,
        Status::already_exists("name")
    );
    let credential = crate::identity::register(c, &login, &x.email, false)?;
    save_password(c.db, &login, &x.password)?;
    Ok(credential)
}

pub fn password_login(c: &Ctx, x: PasswordCredentials) -> R<Credential> {
    // 两个登录入口按同一账号计数。找不到邮箱也执行完整密码派生。
    let login = crate::account_email::login_identifier(c.db, &x.login)?;
    verify(c, &login, &x.password)?;
    c.check_login_space(&login)?;
    ensure!(
        !crate::two_factor::enabled(c.db, &login)?,
        blocked("two-factor authentication required")
    );
    let credential = crate::identity::issue(
        c.db,
        &login,
        TokenSpec {
            role: 5,
            name: "password-login".into(),
            ..Default::default()
        },
    )?;
    c.event("", "password.login", &login, 0)?;
    Ok(credential)
}

pub fn change_password(c: &Ctx, x: PasswordChange) -> R<Empty> {
    c.unrestricted()?;
    validate(&x.password)?;
    verify(c, &c.user, &x.current_password)?;
    save_password(c.db, &c.user, &x.password)?;
    crate::two_factor::revoke_pending(c.db, &c.user)?;
    c.db.execute(
        "DELETE FROM account_email_actions WHERE login=? AND kind='reset'",
        [&c.user],
    )?;
    // 当前调用者会话继续使用，其他登录会话和个人令牌全部撤销。
    crate::git::check_revocation(c, &c.user)?;
    c.db.execute(
        "DELETE FROM tokens WHERE login=? AND id<>?",
        params![c.user, c.token],
    )?;
    c.event("", "password.changed", &c.user, 0)?;
    Ok(Empty {})
}

pub(crate) fn initialize(db: &mut Connection, root: &Path) -> R<()> {
    let tx = db.transaction()?;
    if tx.execute("INSERT INTO settings(key,value) VALUES('password_admin_initialized','1') ON CONFLICT DO NOTHING", [])? == 1 {
        // 既有同名用户或组织保持原有权限与凭据，不在升级时提权。
        if tx.execute("INSERT INTO principals(name,kind,admin) VALUES('opengit','user',TRUE) ON CONFLICT DO NOTHING", [])? == 1 {
            crate::account_email::assign_placeholder(&tx, "opengit")?;
            save_password(&tx, "opengit", "opengit")?;
            tx.execute("INSERT INTO settings(key,value) VALUES('password_seed_admin','opengit') ON CONFLICT DO NOTHING", [])?;
            auth(&tx, root, "")?.event("", "account.initialized", "opengit", 0)?;
            eprintln!("default administrator initialized; change its password before remote use");
        }
    }
    tx.commit()?;
    Ok(())
}
