// [INPUT]: 注册或本人更新的邮箱、登录标识、Git 作者邮箱及账号状态
// [OUTPUT]: 唯一账号邮箱、改绑后清理旧地址验证记录、历史账号随机占位地址与按邮箱解析的登录名
// [POS]: 与通知邮箱隔离。仅本人读写地址，提交展示仅返回匹配的活跃账号名
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;

pub(crate) fn normalize(value: &str) -> R<String> {
    let invalid = || bad("invalid account email");
    ensure!(!value.chars().any(char::is_control), invalid());
    let email = value.trim().to_ascii_lowercase();
    ensure!(email.is_ascii() && email.len() <= 254, invalid());
    let (local, domain) = email.split_once('@').ok_or_else(invalid)?;
    ensure!(
        (1..=64).contains(&local.len())
            && !local.starts_with('.')
            && !local.ends_with('.')
            && !local.contains("..")
            && local
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".!#$%&'*+/=?^_`{|}~-".contains(&b))
            && domain.contains('.')
            && !domain.ends_with(".invalid")
            && domain.split('.').all(|part| {
                (1..=63).contains(&part.len())
                    && !part.starts_with('-')
                    && !part.ends_with('-')
                    && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }),
        invalid()
    );
    Ok(email)
}

pub(crate) fn create(db: &Connection, login: &str, email: &str) -> R<()> {
    let email = normalize(email)?;
    db.execute(
        "INSERT INTO account_emails(login,email) VALUES(?,?)",
        params![login, email],
    )?;
    Ok(())
}

pub(crate) fn create_pending(db: &Connection, login: &str, email: &str) -> R<()> {
    let email = normalize(email)?;
    db.execute(
        "INSERT INTO account_emails(login,email,placeholder,verified) VALUES(?,?,FALSE,FALSE)",
        params![login, email],
    )?;
    Ok(())
}

pub(crate) fn assign_placeholder(db: &Connection, login: &str) -> R<()> {
    db.execute(
        "INSERT INTO account_emails(login,email,placeholder) VALUES(?,?,TRUE)",
        params![login, format!("{}@users.invalid", id())],
    )?;
    Ok(())
}

pub(crate) fn backfill(db: &Connection) -> R<()> {
    // 分批回填，也覆盖已停用的个人账号。重复恢复时保留已绑定或已分配的地址。
    loop {
        let users = db.rows(
            "SELECT p.name FROM principals p LEFT JOIN account_emails e ON e.login=p.name
             WHERE p.kind='user' AND e.login IS NULL ORDER BY p.name LIMIT 512",
            [],
            |row| row.get::<_, String>(0),
        )?;
        if users.is_empty() {
            return Ok(());
        }
        for login in users {
            assign_placeholder(db, &login)?;
        }
    }
}

pub(crate) fn get_account_email(c: &Ctx, _: Empty) -> R<AccountEmail> {
    c.unrestricted()?;
    c.db.query_row(
        "SELECT email,placeholder FROM account_emails WHERE login=?",
        [&c.user],
        |row| {
            Ok(AccountEmail {
                email: row.get(0)?,
                placeholder: row.get(1)?,
            })
        },
    )
}

pub(crate) fn update_account_email(c: &Ctx, input: AccountEmail) -> R<AccountEmail> {
    c.unrestricted()?;
    let email = normalize(&input.email)?;
    ensure!(
        c.db.execute(
            "UPDATE account_emails SET email=?,placeholder=FALSE,verified=TRUE WHERE login=?",
            params![email, c.user],
        )? == 1,
        absent()
    );
    // 改绑后再改回旧地址也需要重新证明归属，不能复用历史验证。
    c.db.execute(
        "DELETE FROM account_email_actions WHERE login=? AND email<>?",
        params![c.user, email],
    )?;
    c.access_log("account.email.updated", "")?;
    Ok(AccountEmail {
        email,
        placeholder: false,
    })
}

pub(crate) fn login_identifier(db: &Connection, identifier: &str) -> R<String> {
    if !identifier.contains('@') {
        return name(identifier).map_err(|_| unauth());
    }
    let email = identifier.trim();
    ensure!(
        email.is_ascii() && email.len() <= 254 && !identifier.chars().any(char::is_control),
        unauth()
    );
    let key = email.to_ascii_lowercase();
    // 任何含 @ 的标识都不是合法用户名。未命中时仍进入相同的限速和密码验证流程。
    Ok(db
        .query_row(
            "SELECT login FROM account_emails WHERE email=?",
            [&key],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .unwrap_or(key))
}

pub(crate) fn matching_email(db: &Connection, login: &str) -> R<Option<String>> {
    db.query_row(
        "SELECT e.email FROM account_emails e JOIN principals p ON p.name=e.login
         WHERE e.login=? AND NOT e.placeholder AND p.kind='user' AND NOT p.disabled",
        [&login],
        |row| row.get(0),
    )
    .optional()
}

// 平台生成的提交保留原有隐私地址，系统提交使用的 git@opengit.invalid 不属于个人。
fn internal_author(email: &str) -> Option<&str> {
    let (login, domain) = email.split_once('@')?;
    (domain.eq_ignore_ascii_case("opengit.invalid") && !login.eq_ignore_ascii_case("git"))
        .then_some(login)
}

pub(crate) fn matches_author(login: &str, email: Option<&str>, author: &str) -> bool {
    let author = author.trim();
    email.is_some_and(|e| e.eq_ignore_ascii_case(author))
        || internal_author(author).is_some_and(|user| user.eq_ignore_ascii_case(login))
}

pub(crate) fn author_login(db: &Connection, email: &str) -> R<Option<String>> {
    let email = email.trim();
    if email.is_empty() || email.len() > 254 || !email.is_ascii() || email.contains('\0') {
        return Ok(None);
    }
    let (sql, key) = if let Some(login) = internal_author(email) {
        (
            "SELECT name FROM principals WHERE name=? AND kind='user' AND NOT disabled",
            login,
        )
    } else {
        (
            "SELECT e.login FROM account_emails e JOIN principals p ON p.name=e.login
          WHERE e.email=? AND NOT e.placeholder AND p.kind='user' AND NOT p.disabled",
            email,
        )
    };
    db.query_row(sql, [&key.to_ascii_lowercase()], |row| row.get(0))
        .optional()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_have_one_canonical_form() -> R<()> {
        assert_eq!(
            normalize(" A.b+Dev@EXAMPLE.Test  ")?,
            "a.b+dev@example.test"
        );
        for invalid in [
            "",
            " @example.com",
            "a@b",
            "a@@example.com",
            "a..b@example.com",
            "a@-example.org",
            ".name@example.com",
            "name.@example.com",
            "a@b..c",
            "a@users.invalid",
            "foo@OpenGit.INVALID",
            "a@b.c\n",
            "a b@x.org",
            "ä@example.com",
            &format!("{}@example.com", "a".repeat(65)),
            &format!("a@{}.example.com", "b".repeat(64)),
        ] {
            assert!(normalize(invalid).is_err(), "{invalid:?}");
        }
        Ok(())
    }

    #[test]
    fn migration_fills_existing_accounts_once_without_reusing_notification_email() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute_batch(
            "DROP TABLE account_emails;
             DROP TABLE registration_settings;
             DROP TABLE two_factor_methods;
             DROP TABLE two_factor_recovery_codes;
             DROP TABLE two_factor_challenges;
             DROP TABLE account_email_deliveries;
             DROP TABLE account_email_actions;
             DROP INDEX site_token_expiry; DROP TABLE site_user_tokens; DROP TABLE site_project_members; DROP TABLE site_projects; DROP TABLE site_accounts; DROP TABLE site_user_mappings; DROP TABLE site_integrations;
             DROP TABLE issue_attachments;
             DELETE FROM schema_migrations WHERE version>=29;
             PRAGMA user_version=28;
             INSERT INTO principals(name,kind,disabled) VALUES ('alice','user',0),('retired','user',1),('team','org',0);
             INSERT INTO email_preferences(login,email,enabled,verified) VALUES('alice','notify@example.org',1,1);",
        )?;
        crate::migrations::prepare(root.path(), &mut db, None)?;
        let read = |db: &Connection| {
            db.rows(
                "SELECT login,email FROM account_emails WHERE placeholder ORDER BY login",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
        };
        let first = read(&db)?;
        assert_eq!(first.len(), 2);
        assert_eq!(first[0].0, "alice");
        assert_eq!(first[1].0, "retired");
        assert_ne!(first[0].1, first[1].1);
        for (login, address) in &first {
            let random = address.strip_suffix("@users.invalid").unwrap();
            assert_eq!(random.len(), 32);
            assert!(random.bytes().all(|b| b.is_ascii_hexdigit()));
            assert_eq!(login_identifier(&db, address)?, *login);
            assert_eq!(author_login(&db, address)?, None);
            assert_eq!(matching_email(&db, login)?, None);
        }
        assert_eq!(author_login(&db, "notify@example.org")?, None);
        assert_eq!(
            author_login(&db, "alice@opengit.invalid")?.as_deref(),
            Some("alice")
        );
        assert_eq!(author_login(&db, "retired@opengit.invalid")?, None);
        assert!(!matches_author("git", None, "git@opengit.invalid"));
        assert!(db.query_row(
            "SELECT enabled AND verified AND email='notify@example.org'
             FROM email_preferences WHERE login='alice'",
            [],
            |row| row.get::<_, bool>(0)
        )?);
        crate::migrations::prepare(root.path(), &mut db, None)?;
        backfill(&db)?;
        assert_eq!(read(&db)?, first);
        Ok(())
    }
}
