// [INPUT]: 完整实例管理员身份、用户账号、初始密码、目标角色与启停状态
// [OUTPUT]: 含账号邮箱的管理员目录、无令牌开户、角色变更、启停与保留历史署名的删除，审计仅记录目标登录名
// [POS]: 目录查询只读，变更在全局写事务内复核权限、资源归属与撤权，任何检查失败均回滚
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{identity, passwords, store::*};

pub(crate) fn admin_list_users(c: &Ctx, x: Page) -> R<AdminUsers> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    ensure!(
        x.after >= 0 && !x.deleted && x.query.len() <= 200 && !x.query.contains('\0'),
        bad("user query")
    );
    let matches = c.db.dialect("instr(p.name,?)>0", "strpos(p.name,?)>0");
    let sql = format!(
        "SELECT p.name,p.display,p.disabled,p.admin,coalesce(a.seed,''),coalesce(e.email,'')
        FROM principals p LEFT JOIN user_avatars a ON a.login=p.name
        LEFT JOIN account_emails e ON e.login=p.name
        WHERE p.kind='user' AND {matches} ORDER BY p.name LIMIT ? OFFSET ?"
    );
    let users = list(
        c.db,
        &sql,
        params![x.query.to_ascii_lowercase(), limit(x.limit), x.after],
        |r| {
            Ok(AdminUser {
                login: r.get(0)?,
                display: r.get(1)?,
                disabled: r.get(2)?,
                admin: r.get(3)?,
                avatar_seed: r.get(4)?,
                email: r.get(5)?,
            })
        },
    )?;
    Ok(AdminUsers { users })
}

fn target(c: &Ctx, requested: &str) -> R<String> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    let login = name(requested)?;
    // 全局写锁内调用者仍是启用的管理员，禁止自操作即可保留至少一位管理员。
    ensure!(login != c.user, denied());
    Ok(login)
}

pub(crate) fn admin_create_user(c: &Ctx, x: AdminCreateUserRequest) -> R<User> {
    let login = target(c, &x.login)?;
    passwords::validate(&x.password)?;
    identity::create_user(c, &login, &x.email, x.admin)?;
    passwords::save_password(c.db, &login, &x.password)?;
    c.db.execute("DELETE FROM invitations WHERE login=?", [&login])?;
    let action = if x.admin {
        "admin.created"
    } else {
        "user.created"
    };
    c.event("", action, &login, 0)?;
    Ok(User {
        login,
        admin: x.admin,
        ..Default::default()
    })
}

pub(crate) fn admin_set_user_role(c: &Ctx, x: AdminUserRole) -> R<User> {
    let login = target(c, &x.login)?;
    let admin = x.admin.ok_or_else(|| bad("missing user role"))?;
    let mut user = identity::profile(
        c,
        User {
            login,
            ..Default::default()
        },
    )?;
    if user.admin == admin {
        return Ok(user);
    }
    let login = &user.login;
    let can_sign_in: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM passwords p JOIN account_emails e ON e.login=p.login
         WHERE p.login=? AND (e.verified OR e.placeholder))",
        [login],
        |r| r.get(0),
    )?;
    ensure!(
        !admin || can_sign_in,
        blocked("administrator requires a local password and verified account")
    );
    crate::git::check_revocation(c, login)?;
    crate::two_factor::revoke_pending(c.db, login)?;
    c.db.execute(
        "DELETE FROM account_email_actions WHERE login=? AND kind='reset'",
        [login],
    )?;
    // 旧令牌不能继承管理员权限。无密码的历史管理员降权后仍需个人令牌访问普通账号。
    c.db.execute(
        "DELETE FROM tokens WHERE login=? AND (service OR ?)",
        params![login, can_sign_in],
    )?;
    c.db.execute(
        "UPDATE principals SET admin=? WHERE name=?",
        params![admin, login],
    )?;
    c.event(
        "",
        if admin {
            "admin.granted"
        } else {
            "admin.revoked"
        },
        login,
        0,
    )?;
    user.admin = admin;
    Ok(user)
}

fn revoke_access(c: &Ctx, login: &str) -> R<()> {
    crate::git::check_revocation(c, login)?;
    identity::owners(c)?;
    crate::two_factor::revoke_pending(c.db, login)?;
    c.db.execute("DELETE FROM account_email_actions WHERE login=?", [&login])?;
    c.db.execute("DELETE FROM tokens WHERE login=?", [&login])?;
    c.db.execute("DELETE FROM ssh_keys WHERE login=?", [&login])?;
    Ok(())
}

pub(crate) fn set_disabled(c: &Ctx, x: User) -> R<Empty> {
    let login = target(c, &x.login)?;
    ensure!(
        c.db.execute(
            "UPDATE principals SET disabled=? WHERE name=? AND kind='user'",
            params![x.disabled, login]
        )? == 1,
        absent()
    );
    if x.disabled {
        revoke_access(c, &login)?;
    }
    c.event(
        "",
        if x.disabled { "disabled" } else { "enabled" },
        &login,
        0,
    )?;
    Ok(Empty {})
}

fn check_ownership(c: &Ctx, login: &str) -> R<()> {
    let incoming = c.db.dialect(
        "SELECT EXISTS(SELECT 1 FROM repos WHERE json_extract(body,'$.transfer_to')=?)",
        "SELECT EXISTS(SELECT 1 FROM repos WHERE body::jsonb->>'transfer_to'=?)",
    );
    for (sql, message) in [
        (
            "SELECT EXISTS(SELECT 1 FROM repos WHERE owner=?)",
            "user owns repositories",
        ),
        (
            "SELECT EXISTS(SELECT 1 FROM projects WHERE owner=?)",
            "user owns projects",
        ),
        (
            "SELECT EXISTS(SELECT 1 FROM site_user_mappings WHERE login=?)",
            "user has site mappings",
        ),
        (incoming, "user has pending repository transfers"),
    ] {
        ensure!(
            !c.db.query_row(sql, [&login], |r| r.get::<_, bool>(0))?,
            blocked(message)
        );
    }
    Ok(())
}

pub(crate) fn admin_delete_user(c: &Ctx, x: Login) -> R<Empty> {
    let login = target(c, &x.login)?;
    // 保留登录名作为历史署名与外键的锚点，禁止重新注册后继承旧身份。
    ensure!(
        c.db.execute(
            "UPDATE principals SET kind='deleted',disabled=TRUE,admin=FALSE,display='' WHERE name=? AND kind='user'",
            [&login]
        )? == 1,
        absent()
    );
    check_ownership(c, &login)?;
    revoke_access(c, &login)?;
    for table in [
        "passwords",
        "two_factor_methods",
        "two_factor_recovery_codes",
        "account_emails",
        "email_preferences",
        "user_avatars",
        "user_profiles",
        "user_preferences",
        "home_layout_preferences",
        "pinned_repositories",
        "saved_searches",
        "prefs",
        "inbox",
        "members",
        "grants",
        "site_accounts",
        "invitations",
    ] {
        c.db.execute(&format!("DELETE FROM {table} WHERE login=?"), [&login])?;
    }
    c.event("", "user.deleted", &login, 0)?;
    Ok(Empty {})
}

#[cfg(test)]
#[path = "admin_users_tests.rs"]
mod tests;
