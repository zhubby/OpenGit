// [INPUT]: 需要验证的账号邮箱、一次性动作令牌和密码找回请求
// [OUTPUT]: 按开放策略触发注册邮箱验证、凭原注册资料重发、密码找回及撤销登录挑战
// [POS]: 1.15 账号安全核心。令牌只保存摘要和卷内密文，投递与通知邮件隔离
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{instance_secrets::Keys, passwords, store::*};

const ACTION_TTL: i64 = 600;
const MAX_ATTEMPTS: i64 = 5;

pub(crate) fn binding(login: &str, kind: &str, email: &str) -> String {
    format!("account-action\n{kind}\n{login}\n{email}")
}

fn mail_enabled(c: &Ctx<'_>) -> R<()> {
    ensure!(
        c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM mail_settings WHERE id=1 AND enabled)",
            [],
            |r| r.get::<_, bool>(0),
        )?,
        blocked("system email disabled")
    );
    Ok(())
}

pub(crate) fn queue_verification(c: &Ctx<'_>, login: &str, email: &str) -> R<i64> {
    let email = crate::account_email::normalize(email)?;
    mail_enabled(c)?;
    let kind = "verify";
    if let Some(app) = c.app {
        app.limits.count_auth(
            format!("account-email:{}", hash(format!("{login}:{email}"))),
            3,
        )?;
    }
    c.db.execute(
        "DELETE FROM account_email_actions WHERE login=? AND kind=?",
        params![login, kind],
    )?;
    let token = format!("og_email_{}{}", id(), id());
    let digest = hash(&token);
    let expires = now() + ACTION_TTL;
    let sealed = Keys::Mail.seal(
        c.root,
        binding(login, kind, &email),
        token.as_bytes().to_vec(),
    )?;
    c.db.execute(
        "INSERT INTO account_email_actions(digest,login,kind,email,sealed,expires_at,created_at)
         VALUES(?,?,?,?,?,?,?)",
        params![digest, login, kind, email, sealed, expires, now()],
    )?;
    c.db.execute(
        "INSERT INTO account_email_deliveries(digest,retry_at) VALUES(?,?)",
        params![digest, now()],
    )?;
    c.mail_queued.set(true);
    Ok(expires)
}

fn policy_requires_email(c: &Ctx<'_>) -> R<bool> {
    let (mode, required): (String, bool) = c.db.query_row(
        "SELECT mode,require_email_verify FROM registration_settings WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(mode == "verified_email" || (mode == "open" && required))
}

pub(crate) fn register_with_email_verification(
    c: &Ctx<'_>,
    x: PasswordCredentials,
) -> R<EmailActionResult> {
    ensure!(
        policy_requires_email(c)?,
        blocked("email verification is not required")
    );
    let login = name(&x.login)?;
    let email = crate::account_email::normalize(&x.email)?;
    passwords::validate(&x.password)?;
    if c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM principals WHERE name=?)",
        [&login],
        |r| r.get::<_, bool>(0),
    )? {
        // 仅原注册人能重发。禁止改写密码、邮箱或已验证账号。
        ensure!(
            c.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM account_emails WHERE login=? AND email=? AND NOT verified AND NOT placeholder)",
                params![login, email],
                |r| r.get::<_, bool>(0),
            )?,
            Status::already_exists("name")
        );
        passwords::verify_pending(c, &login, &x.password)?;
        return Ok(EmailActionResult {
            accepted: true,
            expires: queue_verification(c, &login, &email)?,
            login,
            ..Default::default()
        });
    }
    ensure!(
        !c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM account_emails WHERE email=?)",
            [&email],
            |r| r.get::<_, bool>(0),
        )?,
        Status::already_exists("email")
    );
    mail_enabled(c)?;
    c.db.execute(
        "INSERT INTO principals(name,kind,admin) VALUES(?,'user',FALSE)",
        [&login],
    )?;
    crate::account_email::create_pending(c.db, &login, &email)?;
    passwords::save_password(c.db, &login, &x.password)?;
    let expires = queue_verification(c, &login, &email)?;
    Ok(EmailActionResult {
        accepted: true,
        expires,
        credential: None,
        login,
        verified: false,
    })
}

pub(crate) fn request_account_email_verification(c: &Ctx<'_>, _: Empty) -> R<EmailActionResult> {
    c.unrestricted()?;
    let (email, placeholder, verified): (String, bool, bool) = c.db.query_row(
        "SELECT email,placeholder,verified FROM account_emails WHERE login=?",
        [&c.user],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    ensure!(!placeholder, bad("replace placeholder account email first"));
    if verified {
        return Ok(EmailActionResult {
            accepted: true,
            verified: true,
            ..Default::default()
        });
    }
    let expires = queue_verification(c, &c.user, &email)?;
    Ok(EmailActionResult {
        accepted: true,
        expires,
        login: c.user.clone(),
        ..Default::default()
    })
}

pub(crate) fn verify_account_email(c: &Ctx<'_>, x: EmailAction) -> R<EmailActionResult> {
    ensure!((32..=256).contains(&x.token.len()), unauth());
    if let Some(app) = c.app {
        app.limits.count_auth(
            format!("email-action:{}", hash(&x.token)),
            MAX_ATTEMPTS as u64,
        )?;
    }
    let digest = hash(&x.token);
    let row: Option<(String, String, String, i64, i64, bool)> =
        c.db.query_row(
            "SELECT a.login,a.kind,a.email,a.expires_at,a.consumed_at,p.disabled
         FROM account_email_actions a JOIN principals p ON p.name=a.login WHERE a.digest=?",
            [&digest],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?;
    let Some((login, kind, email, expires, consumed, disabled)) = row else {
        return Err(unauth());
    };
    ensure!(
        kind == "verify" && !disabled && consumed == 0 && expires > now(),
        unauth()
    );
    let sealed: String = c.db.query_row(
        "SELECT sealed FROM account_email_actions WHERE digest=?",
        [&digest],
        |r| r.get(0),
    )?;
    let expected = Keys::Mail.open(c.root, binding(&login, &kind, &email), &sealed)?;
    ensure!(expected == x.token.as_bytes(), unauth());
    ensure!(
        c.db.execute(
            "UPDATE account_email_actions SET consumed_at=? WHERE digest=? AND consumed_at=0",
            params![now(), digest],
        )? == 1,
        unauth()
    );
    c.db.execute(
        "UPDATE account_emails SET verified=TRUE,placeholder=FALSE WHERE login=? AND email=?",
        params![login, email],
    )?;
    c.db.execute(
        "DELETE FROM account_email_deliveries WHERE digest=?",
        [&digest],
    )?;
    let credential = crate::identity::issue(
        c.db,
        &login,
        TokenSpec {
            role: 5,
            name: "email-verification".into(),
            ..Default::default()
        },
    )?;
    Ok(EmailActionResult {
        accepted: true,
        expires: 0,
        credential: Some(credential),
        login,
        verified: true,
    })
}

pub(crate) fn request_password_reset(c: &Ctx<'_>, x: PasswordResetRequest) -> R<Empty> {
    let Ok(email) = crate::account_email::normalize(&x.email) else {
        return Ok(Empty {});
    };
    if let Some(app) = c.app {
        app.limits
            .count_auth(format!("password-reset:{}", hash(&email)), 3)?;
    }
    let row: Option<(String, bool, bool, bool)> =
        c.db.query_row(
            "SELECT e.login,e.placeholder,e.verified,p.disabled FROM account_emails e
         JOIN principals p ON p.name=e.login WHERE e.email=? AND p.kind='user'",
            [&email],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((login, placeholder, verified, disabled)) = row else {
        return Ok(Empty {});
    };
    if placeholder || !verified || disabled {
        return Ok(Empty {});
    }
    if mail_enabled(c).is_err() {
        return Ok(Empty {});
    }
    let kind = "reset";
    c.db.execute(
        "DELETE FROM account_email_actions WHERE login=? AND kind=?",
        params![login, kind],
    )?;
    let token = format!("og_reset_{}{}", id(), id());
    let digest = hash(&token);
    let expires = now() + ACTION_TTL;
    let sealed = Keys::Mail.seal(
        c.root,
        binding(&login, kind, &email),
        token.as_bytes().to_vec(),
    )?;
    c.db.execute(
        "INSERT INTO account_email_actions(digest,login,kind,email,sealed,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
        params![digest, login, kind, email, sealed, expires, now()],
    )?;
    c.db.execute(
        "INSERT INTO account_email_deliveries(digest,retry_at) VALUES(?,?)",
        params![digest, now()],
    )?;
    c.mail_queued.set(true);
    Ok(Empty {})
}

pub(crate) fn complete_password_reset(
    c: &Ctx<'_>,
    x: PasswordResetCompletion,
) -> R<PasswordResetResult> {
    ensure!((32..=256).contains(&x.token.len()), unauth());
    passwords::validate(&x.password)?;
    if let Some(app) = c.app {
        app.limits.count_auth(
            format!("reset-action:{}", hash(&x.token)),
            MAX_ATTEMPTS as u64,
        )?;
    }
    let digest = hash(&x.token);
    let row: Option<(String, String, String, i64, i64, bool)> = c.db.query_row(
        "SELECT a.login,a.email,a.sealed,a.expires_at,a.consumed_at,p.disabled FROM account_email_actions a JOIN principals p ON p.name=a.login WHERE a.digest=? AND a.kind='reset'",
        [&digest], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)),
    ).optional()?;
    let Some((login, email, sealed, expires, consumed, disabled)) = row else {
        return Err(unauth());
    };
    ensure!(!disabled && consumed == 0 && expires > now(), unauth());
    let expected = Keys::Mail.open(c.root, binding(&login, "reset", &email), &sealed)?;
    ensure!(expected == x.token.as_bytes(), unauth());
    crate::git::check_revocation(c, &login)?;
    passwords::save_password(c.db, &login, &x.password)?;
    crate::two_factor::revoke_pending(c.db, &login)?;
    c.db.execute(
        "UPDATE account_email_actions SET consumed_at=? WHERE digest=? AND consumed_at=0",
        params![now(), digest],
    )?;
    c.db.execute(
        "DELETE FROM account_email_deliveries WHERE digest=?",
        [&digest],
    )?;
    c.db.execute("DELETE FROM tokens WHERE login=?", [&login])?;
    Ok(PasswordResetResult { login })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_context(root: &std::path::Path) -> R<Connection> {
        std::fs::create_dir_all(root.join("pending"))?;
        let mut db = Connection::local(root)?;
        crate::migrations::prepare(root, &mut db, Some(id()))?;
        db.execute_batch(
            "INSERT INTO mail_settings VALUES(1,TRUE,'127.0.0.1',25,'local','','system@example.invalid','');",
        )?;
        db.execute(
            "UPDATE registration_settings SET mode='verified_email' WHERE id=1",
            [],
        )?;
        Ok(db)
    }

    fn action_token(c: &Ctx<'_>, kind: &str) -> R<String> {
        let (login, email, sealed): (String, String, String) = c.db.query_row(
            "SELECT login,email,sealed FROM account_email_actions WHERE kind=? ORDER BY created_at DESC LIMIT 1",
            [&kind],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok(String::from_utf8(Keys::Mail.open(
            c.root,
            binding(&login, kind, &email),
            &sealed,
        )?)?)
    }

    #[test]
    fn registration_verification_and_password_reset_are_one_time() -> R<()> {
        let root = tempfile::tempdir()?;
        let db = test_context(root.path())?;
        let admin = auth(&db, root.path(), "")?;
        let pending = register_with_email_verification(
            &admin,
            PasswordCredentials {
                login: "alice".into(),
                password: "password-123".into(),
                email: "alice@example.org".into(),
            },
        )?;
        assert!(pending.accepted && pending.credential.is_none());
        let first = action_token(&admin, "verify")?;
        let retry = PasswordCredentials {
            login: "alice".into(),
            email: "alice@example.org".into(),
            password: "password-123".into(),
        };
        for wrong in [
            PasswordCredentials {
                email: "other@example.org".into(),
                ..retry.clone()
            },
            PasswordCredentials {
                password: "incorrect".into(),
                ..retry.clone()
            },
        ] {
            assert!(register_with_email_verification(&admin, wrong).is_err());
            assert!(action_token(&admin, "verify")? == first);
        }
        assert!(
            register_with_email_verification(&admin, retry.clone())?
                .credential
                .is_none()
        );
        assert!(verify_account_email(&admin, EmailAction { token: first }).is_err());
        let token = action_token(&admin, "verify")?;
        let verified = verify_account_email(
            &admin,
            EmailAction {
                token: token.clone(),
            },
        )?;
        assert!(verified.credential.is_some());
        assert!(register_with_email_verification(&admin, retry).is_err());
        db.execute_batch("INSERT INTO two_factor_challenges(digest,login,issued_at,expires_at) VALUES('pending','alice',1,2);")?;
        assert!(verify_account_email(&admin, EmailAction { token }).is_err());

        let anonymous = auth(&db, root.path(), "")?;
        request_password_reset(
            &anonymous,
            PasswordResetRequest {
                email: "alice@example.org".into(),
            },
        )?;
        let reset = action_token(&admin, "reset")?;
        let result = complete_password_reset(
            &anonymous,
            PasswordResetCompletion {
                token: reset.clone(),
                password: "password-456".into(),
            },
        )?;
        assert_eq!(result.login, "alice");
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM two_factor_challenges", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        assert!(
            complete_password_reset(
                &anonymous,
                PasswordResetCompletion {
                    token: reset,
                    password: "password-789".into()
                }
            )
            .is_err()
        );
        assert!(
            db.query_row("SELECT COUNT(*) FROM tokens WHERE login='alice'", [], |r| r
                .get::<_, i64>(0))?
                == 0
        );
        Ok(())
    }
}
