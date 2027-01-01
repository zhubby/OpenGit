// [INPUT]: 完整个人身份、组织通知开关、管理员 SMTP 配置、测试收件地址和本人邮箱验证请求
// [OUTPUT]: 只写凭据、即时测试邮件、限频验证与通过验证后启用的通知地址
// [POS]: 系统发信和个人收信的权限边界，入队与业务操作同事务提交
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    instance_secrets::{Keys, random},
    store::*,
};
use lettre::Address;

#[path = "mail_delivery.rs"]
mod delivery;
pub(crate) use delivery::send_test_email;

#[cfg(test)]
#[path = "mail_tests.rs"]
mod tests;

const LIFETIME: i64 = 600;
const MAX_FAILURES: i64 = 5;

fn address(value: &str) -> R<Address> {
    ensure!(
        value.len() <= 254 && !value.chars().any(char::is_control),
        bad("invalid email address")
    );
    value.parse().map_err(|_| bad("invalid email address"))
}

fn settings(db: &Connection) -> R<(MailSettings, String)> {
    let row = db.query_row(
        "SELECT enabled,host,port,security,username,sender,sealed FROM mail_settings WHERE id=1",
        [],
        |r| {
            let sealed: String = r.get(6)?;
            let config = MailSettings {
                enabled: r.get(0)?,
                host: r.get(1)?,
                port: r.get(2)?,
                security: r.get(3)?,
                username: r.get(4)?,
                sender: r.get(5)?,
                has_password: !sealed.is_empty(),
                password: String::new(),
            };
            Ok((config, sealed))
        },
    ).optional()?;
    Ok(row.unwrap_or_else(|| {
        let config = MailSettings {
            security: "tls".into(),
            port: 465,
            ..Default::default()
        };
        (config, String::new())
    }))
}

fn password_binding(config: &MailSettings) -> String {
    format!(
        "smtp\n{}\n{}\n{}\n{}",
        config.security, config.host, config.port, config.username
    )
}

fn check_server(config: &MailSettings) -> R<()> {
    let host = &config.host;
    ensure!((1..=65535).contains(&config.port), bad("invalid SMTP port"));
    ensure!(
        host.len() <= 253
            && (host.parse::<std::net::IpAddr>().is_ok()
                || host.split('.').all(|label| {
                    (1..=63).contains(&label.len())
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-')
                })),
        bad("invalid SMTP host")
    );
    ensure!(
        matches!(config.security.as_str(), "tls" | "starttls")
            || (config.security == "local"
                && matches!(host.as_str(), "127.0.0.1" | "::1")
                && config.username.is_empty()
                && config.password.is_empty()
                && !config.has_password),
        bad("invalid SMTP security")
    );
    ensure!(
        config.username.len() <= 256
            && config.password.len() <= 1024
            && !config.username.chars().any(char::is_control)
            && !config.password.chars().any(char::is_control)
            && (!config.username.is_empty() || config.password.is_empty()),
        bad("invalid SMTP credentials")
    );
    address(&config.sender)?;
    Ok(())
}

pub(crate) fn get_mail_settings(c: &Ctx, _: Empty) -> R<MailSettings> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    Ok(settings(c.db)?.0)
}

pub(crate) fn update_mail_settings(c: &Ctx, mut input: MailSettings) -> R<MailSettings> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    input.has_password = false;
    check_server(&input)?;
    let (old, previous) = settings(c.db)?;
    let binding = password_binding(&input);
    let sealed = if !input.password.is_empty() {
        let secret = std::mem::take(&mut input.password);
        Keys::Mail.seal(c.root, binding, secret.into_bytes())?
    } else if !input.username.is_empty() && binding == password_binding(&old) {
        if input.enabled && !previous.is_empty() {
            Keys::Mail.open(c.root, binding, &previous)?;
        }
        previous
    } else {
        String::new()
    };
    ensure!(
        !input.enabled || input.username.is_empty() || !sealed.is_empty(),
        bad("SMTP password required")
    );
    c.db.execute(
        "INSERT INTO mail_settings(id,enabled,host,port,security,username,sender,sealed)
         VALUES(1,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,
         host=excluded.host,port=excluded.port,security=excluded.security,
         username=excluded.username,sender=excluded.sender,sealed=excluded.sealed",
        params![
            input.enabled,
            input.host,
            input.port,
            input.security,
            input.username,
            input.sender,
            sealed
        ],
    )?;
    if !input.enabled
        || password_binding(&old) != password_binding(&input)
        || old.sender != input.sender
    {
        // 旧任务及未完成验证不得转发到新服务器。
        c.db.execute_batch(
            "DELETE FROM mail_deliveries;
             DELETE FROM account_email_deliveries;
             UPDATE email_preferences SET challenge='' WHERE challenge<>'';",
        )?;
    }
    c.access_log("mail.updated", "")?;
    input.has_password = !sealed.is_empty();
    Ok(input)
}

pub(crate) fn get_email_preferences(c: &Ctx, _: Empty) -> R<EmailPreferences> {
    c.unrestricted()?;
    let mut result =
        c.db.query_row(
            "SELECT email,enabled,verified FROM email_preferences WHERE login=?",
            [&c.user],
            |r| {
                Ok(EmailPreferences {
                    email: r.get(0)?,
                    enabled: r.get(1)?,
                    verified: r.get(2)?,
                    ..Default::default()
                })
            },
        )
        .optional()?
        .unwrap_or_default();
    result.available = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM mail_settings WHERE id=1 AND enabled)",
        [],
        |r| r.get(0),
    )?;
    Ok(result)
}

fn challenge_binding(login: &str, email: &str) -> String {
    format!("verification\n{login}\n{email}")
}

fn new_challenge(c: &Ctx, email: &str) -> R<String> {
    let timestamp = now();
    let recent: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM email_preferences WHERE login=? AND sent_at>?)",
        params![c.user, timestamp - 60],
        |r| r.get(0),
    )?;
    ensure!(!recent, full());
    if let Some(app) = c.app {
        app.limits
            .count_auth(format!("email:{}", hash(email.to_ascii_lowercase())), 1)?;
    }
    let code = format!("{:06}", u64::from_be_bytes(random()?) % 1_000_000);
    Keys::Mail.seal(c.root, challenge_binding(&c.user, email), code.into_bytes())
}

pub(crate) fn update_email_preferences(c: &Ctx, input: EmailPreferences) -> R<EmailPreferences> {
    let old = get_email_preferences(c, Empty {})?;
    if input.enabled || !input.email.is_empty() {
        address(&input.email)?;
    }
    ensure!(
        !input.enabled || old.available,
        blocked("system email disabled")
    );
    let verified = old.verified && old.email == input.email;
    if verified && old.enabled == input.enabled {
        return Ok(old);
    }
    let challenge = if input.enabled && !verified {
        new_challenge(c, &input.email)?
    } else {
        String::new()
    };
    let sent = if challenge.is_empty() { 0 } else { now() };
    c.db.execute(
        "INSERT INTO email_preferences(login,email,enabled,verified,challenge,sent_at,failures)
         VALUES(?,?,?,?,?,?,0) ON CONFLICT(login) DO UPDATE SET email=excluded.email,
         enabled=excluded.enabled,verified=excluded.verified,challenge=excluded.challenge,
         sent_at=CASE WHEN excluded.sent_at=0 THEN email_preferences.sent_at ELSE excluded.sent_at END,
         failures=0",
        params![c.user,input.email,input.enabled,verified,challenge,sent],
    )?;
    c.db.execute("DELETE FROM mail_deliveries WHERE login=?", [&c.user])?;
    if !challenge.is_empty() {
        c.db.execute(
            "INSERT INTO mail_deliveries(login,event,retry_at) VALUES(?,0,?)",
            params![c.user, sent],
        )?;
        c.mail_queued.set(true);
    }
    get_email_preferences(c, Empty {})
}

fn challenge(c: &Ctx, login: &str, email: &str) -> R<Option<Vec<u8>>> {
    let encrypted = c.db.query_row(
        "SELECT challenge FROM email_preferences WHERE login=? AND email=? AND enabled AND NOT verified
         AND failures<? AND sent_at>? AND challenge<>''",
        params![login, email, MAX_FAILURES, now()-LIFETIME],
        |r| r.get::<_,String>(0),
    ).optional()?;
    encrypted
        .map(|sealed| Keys::Mail.open(c.root, challenge_binding(login, email), &sealed))
        .transpose()
}

pub(crate) fn verify_email(c: &Ctx, input: EmailVerification) -> R<EmailPreferences> {
    let pref = get_email_preferences(c, Empty {})?;
    ensure!(
        pref.available && pref.enabled && !pref.verified,
        blocked("email verification unavailable")
    );
    ensure!(
        input.code.len() == 6 && input.code.bytes().all(|b| b.is_ascii_digit()),
        bad("invalid verification code")
    );
    let Some(code) = challenge(c, &c.user, &pref.email)? else {
        return Ok(pref);
    };
    if code != input.code.as_bytes() {
        // 返回未验证状态，以便提交失败次数；返回错误会回滚整个 RPC 事务。
        c.db.execute(
            "UPDATE email_preferences SET failures=failures+1,
            challenge=CASE WHEN failures+1>=? THEN '' ELSE challenge END WHERE login=?",
            params![MAX_FAILURES, c.user],
        )?;
        return Ok(pref);
    }
    c.db.execute(
        "UPDATE email_preferences SET verified=true,challenge='',failures=0 WHERE login=?",
        [&c.user],
    )?;
    c.db.execute(
        "DELETE FROM mail_deliveries WHERE login=? AND event=0",
        [&c.user],
    )?;
    get_email_preferences(c, Empty {})
}

pub(crate) fn enqueue(c: &Ctx, event: i64, login: &str) -> R<()> {
    // 仅复制本次写入的站内通知，保留 watch、显式通知和 mute 语义。
    let added = c.db.execute(
        "INSERT INTO mail_deliveries(login,event,retry_at)
         SELECT i.login,i.event,?1 FROM inbox i JOIN email_preferences p ON i.login=p.login
         WHERE i.event=?2 AND (?3='' OR i.login=?3) AND p.enabled AND p.verified
         AND EXISTS(SELECT 1 FROM mail_settings WHERE id=1 AND enabled)
         -- Organization owners can disable email for every repository they own.
         -- Missing rows preserve the pre-settings behavior for existing organizations.
         AND COALESCE((SELECT ons.email_enabled
                       FROM org_notification_settings ons
                       JOIN repos r ON r.owner=ons.org
                       JOIN events e ON e.repo=r.id
                       WHERE e.id=?2), true)
         ON CONFLICT(login,event) DO NOTHING",
        params![now(), event, login],
    )?;
    if added != 0 {
        c.mail_queued.set(true);
    }
    Ok(())
}
