// [INPUT]: 账号密码、TOTP 验证码、登录挑战和恢复码
// [OUTPUT]: 本地 TOTP 的设置、激活码防重放、启停、二次登录挑战、过期清理、凭证变更后撤销和个人令牌
// [POS]: 登录前核对磁盘预留和管理员恢复权限，TOTP 密钥使用独立卷内密钥封装
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{instance_secrets::Keys, passwords, store::*};
use totp_rs::Builder;

const CHALLENGE_TTL: i64 = 300;
const SETUP_TTL: i64 = 600;
const RECOVERY_COUNT: usize = 10;

fn totp(secret: &[u8], login: &str) -> R<totp_rs::Totp> {
    Builder::new()
        .with_secret(secret)
        .with_step_duration(30)
        .with_skew(1)
        .with_account_name(login.to_owned())
        .with_issuer(Some("OpenGit"))
        .build()
        .map_err(|e| bad(&format!("invalid TOTP configuration: {e}")))
}

fn open_secret(c: &Ctx<'_>, login: &str, value: &str) -> R<Vec<u8>> {
    Keys::Totp.open(c.root, format!("totp:{login}"), value)
}

pub(crate) fn enabled(db: &Connection, login: &str) -> R<bool> {
    db.query_row(
        "SELECT COALESCE((SELECT enabled FROM two_factor_methods WHERE login=?), FALSE)",
        [&login],
        |r| r.get(0),
    )
}

fn valid_code(secret: &[u8], code: &str) -> R<i64> {
    ensure!(
        code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()),
        bad("invalid two-factor code")
    );
    let t = totp(secret, "")?;
    let step = t
        .check(code, now() as u64)
        .ok_or_else(|| bad("invalid two-factor code"))?;
    Ok(i64::try_from(step)?)
}

fn recovery_digest(login: &str, code: &str) -> String {
    hash(format!("recovery:{login}:{code}"))
}

fn recovery_code() -> R<String> {
    let bytes = crate::instance_secrets::random::<10>()?;
    let raw = hex::encode(bytes).to_ascii_uppercase();
    Ok(format!(
        "{}-{}-{}-{}",
        &raw[0..4],
        &raw[4..8],
        &raw[8..12],
        &raw[12..16]
    ))
}

fn factor(c: &Ctx<'_>, login: &str, code: &str) -> R<()> {
    let row =
        c.db.query_row(
            "SELECT secret,last_step FROM two_factor_methods WHERE login=? AND enabled",
            [&login],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )
        .optional()?
        .ok_or_else(|| blocked("two-factor authentication is not enabled"))?;
    let secret = open_secret(c, login, &row.0)?;
    if let Ok(step) = valid_code(&secret, code.trim()) {
        ensure!(step > row.1, bad("two-factor code already used"));
        ensure!(c.db.execute(
            "UPDATE two_factor_methods SET last_step=?,updated_at=? WHERE login=? AND last_step<?",
            params![step, now(), login, step],
        )? == 1, bad("two-factor code already used"));
        return Ok(());
    }
    let digest = recovery_digest(login, code.trim());
    ensure!(c.db.execute("UPDATE two_factor_recovery_codes SET used_at=? WHERE login=? AND digest=? AND used_at=0", params![now(),login,digest])? == 1, bad("invalid two-factor code"));
    Ok(())
}

pub(crate) fn get_two_factor_status(c: &Ctx<'_>, _: Empty) -> R<TwoFactorStatus> {
    c.unrestricted()?;
    let enabled = enabled(c.db, &c.user)?;
    let remaining = c.db.query_row(
        "SELECT COUNT(*) FROM two_factor_recovery_codes WHERE login=? AND used_at=0",
        [&c.user],
        |r| r.get(0),
    )?;
    Ok(TwoFactorStatus {
        enabled,
        recovery_codes_remaining: remaining,
    })
}

pub(crate) fn begin_two_factor_setup(c: &Ctx<'_>, x: TwoFactorSetupRequest) -> R<TwoFactorSetup> {
    c.unrestricted()?;
    ensure!(
        !enabled(c.db, &c.user)?,
        blocked("disable two-factor authentication before re-enrolling")
    );
    passwords::verify(c, &c.user, &x.password)?;
    let secret = crate::instance_secrets::random::<20>()?;
    let sealed = Keys::Totp.seal(c.root, format!("totp:{}", c.user), secret.to_vec())?;
    let t = totp(&secret, &c.user)?;
    let uri = t
        .to_url()
        .map_err(|e| bad(&format!("cannot build TOTP URI: {e}")))?;
    let expires = now() + SETUP_TTL;
    c.db.execute("INSERT INTO two_factor_methods(login,secret,enabled,created_at,updated_at,setup_expires,last_step) VALUES(?,?,FALSE,?,?,?, -1) ON CONFLICT(login) DO UPDATE SET secret=excluded.secret,enabled=FALSE,updated_at=excluded.updated_at,setup_expires=excluded.setup_expires,last_step=-1", params![c.user,sealed,now(),now(),expires])?;
    Ok(TwoFactorSetup {
        secret: totp_rs::Secret::from(secret.as_slice()).to_base32(),
        otpauth_uri: uri,
        expires,
    })
}

pub(crate) fn confirm_two_factor_setup(c: &Ctx<'_>, x: TwoFactorCode) -> R<TwoFactorRecoveryCodes> {
    c.unrestricted()?;
    let (sealed, expires) =
        c.db.query_row(
            "SELECT secret,setup_expires FROM two_factor_methods WHERE login=? AND NOT enabled",
            [&c.user],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )
        .optional()?
        .ok_or_else(|| blocked("two-factor setup is not pending"))?;
    ensure!(expires > now(), blocked("two-factor setup expired"));
    let secret = open_secret(c, &c.user, &sealed)?;
    let step = valid_code(&secret, &x.code)?;
    let mut codes = Vec::with_capacity(RECOVERY_COUNT);
    for _ in 0..RECOVERY_COUNT {
        codes.push(recovery_code()?);
    }
    c.db.execute(
        "DELETE FROM two_factor_recovery_codes WHERE login=?",
        [&c.user],
    )?;
    for code in &codes {
        c.db.execute(
            "INSERT INTO two_factor_recovery_codes(login,digest) VALUES(?,?)",
            params![c.user, recovery_digest(&c.user, code)],
        )?;
    }
    c.db.execute(
        "UPDATE two_factor_methods SET enabled=TRUE,setup_expires=0,last_step=?,updated_at=? WHERE login=?",
        params![step, now(), c.user],
    )?;
    c.event("", "two_factor.enabled", &c.user, 0)?;
    Ok(TwoFactorRecoveryCodes { codes })
}

pub(crate) fn revoke_pending(db: &Connection, login: &str) -> R<()> {
    db.execute("DELETE FROM two_factor_challenges WHERE login=?", [&login])?;
    db.execute(
        "DELETE FROM two_factor_methods WHERE login=? AND NOT enabled",
        [&login],
    )?;
    Ok(())
}

pub(crate) fn disable_two_factor(c: &Ctx<'_>, x: TwoFactorDisable) -> R<Empty> {
    c.unrestricted()?;
    passwords::verify(c, &c.user, &x.password)?;
    factor(c, &c.user, &x.code)?;
    revoke_pending(c.db, &c.user)?;
    c.db.execute("DELETE FROM two_factor_methods WHERE login=?", [&c.user])?;
    c.db.execute(
        "DELETE FROM two_factor_recovery_codes WHERE login=?",
        [&c.user],
    )?;
    c.event("", "two_factor.disabled", &c.user, 0)?;
    Ok(Empty {})
}

pub(crate) fn begin_password_login(c: &Ctx<'_>, x: PasswordCredentials) -> R<PasswordLoginResult> {
    let login = crate::account_email::login_identifier(c.db, &x.login)?;
    passwords::verify(c, &login, &x.password)?;
    c.check_login_space(&login)?;
    if !enabled(c.db, &login)? {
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
        return Ok(PasswordLoginResult {
            credential: Some(credential),
            challenge: String::new(),
            expires: 0,
            requires_two_factor: false,
        });
    }
    c.db.execute(
        "DELETE FROM two_factor_challenges WHERE expires_at<=?",
        [&now()],
    )?;
    let plain = format!("og_challenge_{}", id());
    let expires = now() + CHALLENGE_TTL;
    c.db.execute(
        "INSERT INTO two_factor_challenges(digest,login,issued_at,expires_at) VALUES(?,?,?,?)",
        params![hash(&plain), login, now(), expires],
    )?;
    Ok(PasswordLoginResult {
        credential: None,
        challenge: plain,
        expires,
        requires_two_factor: true,
    })
}

pub(crate) fn complete_password_login(c: &Ctx<'_>, x: TwoFactorLogin) -> R<Credential> {
    ensure!(!x.challenge.is_empty(), bad("missing two-factor challenge"));
    if let Some(app) = c.app {
        app.limits
            // This counter lives outside the request transaction. Failed gRPC
            // calls roll back SQL, so the challenge-local budget must be the
            // authoritative five-attempt limit.
            .count_auth(format!("two-factor:{}", hash(&x.challenge)), 5)?;
    }
    let digest = hash(&x.challenge);
    let (login, expires, used, attempts): (String, i64, i64, i64) = c.db.query_row(
        "SELECT c.login,c.expires_at,c.used_at,c.attempts FROM two_factor_challenges c JOIN principals p ON p.name=c.login WHERE c.digest=? AND NOT p.disabled",
        [&digest],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).optional()?.ok_or_else(unauth)?;
    ensure!(used == 0 && expires > now(), unauth());
    ensure!(attempts < 5, unauth());
    c.check_login_space(&login)?;
    if let Err(error) = factor(c, &login, &x.code) {
        c.db.execute(
            "UPDATE two_factor_challenges SET attempts=attempts+1 WHERE digest=? AND used_at=0",
            [&digest],
        )?;
        return Err(error);
    }
    ensure!(c.db.execute("UPDATE two_factor_challenges SET attempts=attempts+1 WHERE digest=? AND used_at=0 AND attempts<5", [&digest])? == 1, unauth());
    ensure!(
        c.db.execute(
            "UPDATE two_factor_challenges SET used_at=? WHERE digest=? AND used_at=0",
            params![now(), digest]
        )? == 1,
        unauth()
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
