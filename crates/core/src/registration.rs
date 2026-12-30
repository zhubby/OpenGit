// [INPUT]: 实例注册策略、管理员更新请求和公共注册上下文
// [OUTPUT]: 注册策略的读取、更新与公共注册门禁
// [POS]: 账号安全领域，统一约束 Web、gRPC 和 CLI 的公开注册入口
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::store::*;

const DEFAULT_MODE: &str = "open";

fn normalize_mode(mode: &str) -> R<&'static str> {
    match mode.trim() {
        "closed" => Ok("closed"),
        "invite_only" => Ok("invite_only"),
        "verified_email" => Ok("verified_email"),
        "open" => Ok("open"),
        _ => Err(bad("invalid registration mode")),
    }
}

fn read(c: &Ctx<'_>) -> R<RegistrationPolicy> {
    let (mode, require_email_verify, version): (String, bool, i64) =
        c.db.query_row(
            "SELECT mode,require_email_verify,version FROM registration_settings WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .unwrap_or_else(|| (DEFAULT_MODE.into(), false, 1));
    Ok(RegistrationPolicy {
        mode,
        require_email_verify,
        version,
    })
}

pub(crate) fn public_allowed(c: &Ctx<'_>) -> R<()> {
    let policy = read(c)?;
    match policy.mode.as_str() {
        "open" if !policy.require_email_verify => Ok(()),
        "verified_email" | "open" => Err(blocked("email verification is required")),
        "closed" => Err(blocked("public registration is disabled")),
        "invite_only" => Err(blocked("registration requires an invitation")),
        _ => Err(blocked("invalid registration policy")),
    }
}

pub(crate) fn get_registration_policy(c: &Ctx<'_>, _: Empty) -> R<RegistrationPolicy> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    read(c)
}

pub(crate) fn update_registration_policy(
    c: &Ctx<'_>,
    input: RegistrationPolicy,
) -> R<RegistrationPolicy> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    let mode = normalize_mode(&input.mode)?;
    let (current,): (i64,) =
        c.db.query_row(
            "SELECT version FROM registration_settings WHERE id=1",
            [],
            |row| Ok((row.get(0)?,)),
        )
        .optional()?
        .unwrap_or((1,));
    ensure!(input.version == 0 || input.version == current, stale());
    let version = current + 1;
    c.db.execute(
        "INSERT INTO registration_settings(id,mode,require_email_verify,updated_at,updated_by,version)
         VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET mode=excluded.mode,
         require_email_verify=excluded.require_email_verify,updated_at=excluded.updated_at,
         updated_by=excluded.updated_by,version=excluded.version",
        params![mode, input.require_email_verify, now(), c.user, version],
    )?;
    c.event("", "registration.policy.updated", mode, 0)?;
    Ok(RegistrationPolicy {
        mode: mode.into(),
        require_email_verify: input.require_email_verify,
        version,
    })
}
