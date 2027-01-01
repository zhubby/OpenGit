// [INPUT]: 实例管理员签发的站点身份、受信外部账号的工号和邮箱、项目成员和本次操作
// [OUTPUT]: 可选永久站点管理凭据、站点一对一身份、可撤销的独立成员授权和最长 60 秒的用户凭据
// [POS]: 站点从服务令牌解析。映射与授权在全局事务中变更，用户操作复核原生权限
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;

const MANAGE: &str = "site:manage";
const TOKEN_PREFIX: &str = "site:";

fn exact_scopes(scopes: &[String]) -> bool {
    scopes.len() == 2
        && scopes.iter().any(|s| s == MANAGE)
        && scopes.iter().any(|s| s == "code:read")
}

pub(crate) fn manager_spec(spec: &TokenSpec) -> bool {
    spec.service && spec.role == 1 && spec.repo.is_empty() && exact_scopes(&spec.scopes)
}

pub(crate) fn register_integration(c: &Ctx, spec: &TokenSpec) -> R<()> {
    ensure!(
        !spec.scopes.iter().any(|s| s == "repository:create"),
        denied()
    );
    if spec.scopes.iter().any(|s| s == MANAGE) {
        ensure!(c.admin && manager_spec(spec), denied());
        ensure!(name(&spec.name)? == spec.name, bad("site integration id"));
        c.db.execute(
            "INSERT INTO site_integrations(id) VALUES(?) ON CONFLICT DO NOTHING",
            [&spec.name],
        )?;
    }
    Ok(())
}

pub(crate) fn site_id(c: &Ctx, token: &str) -> R<Option<String>> {
    c.db.query_row(
        "SELECT i.id FROM tokens t JOIN site_integrations i ON i.id=t.name
         JOIN principals p ON p.name=t.login JOIN token_scopes s ON s.id=t.id
         WHERE t.id=? AND t.service AND t.role=1 AND t.repo='' AND (t.expires=0 OR t.expires>?)
           AND p.kind='user' AND p.admin AND NOT p.disabled
           AND s.scopes IN ('code:read,site:manage','site:manage,code:read')",
        params![token, now()],
        |row| row.get(0),
    )
    .optional()
}

pub(crate) fn is_manager(c: &Ctx) -> bool {
    c.service && c.cap == 1 && c.scope.is_empty() && exact_scopes(&c.permissions)
}

fn integration(c: &Ctx) -> R<String> {
    ensure!(is_manager(c), denied());
    site_id(c, &c.token)?.ok_or_else(denied)
}

pub(crate) fn get_site_integration(c: &Ctx, _: Empty) -> R<SiteIntegration> {
    Ok(SiteIntegration {
        id: integration(c)?,
        instance_fingerprint: crate::identity::instance_fingerprint(c)?,
        employee_id_matching: true,
    })
}

fn subject(user: &str) -> R<()> {
    ensure!(
        (1..=128).contains(&user.len())
            && user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
        bad("site user id")
    );
    Ok(())
}

fn active(c: &Ctx, login: &str) -> R<()> {
    let disabled: bool = c.db.query_row(
        "SELECT disabled FROM principals WHERE name=? AND kind='user'",
        [&login],
        |row| row.get(0),
    )?;
    ensure!(!disabled, denied());
    Ok(())
}

// 工号按登录名规则精确比对。无效名称和组织都不能提供用户身份。
fn employee_login(c: &Ctx, employee_id: &str) -> R<Option<String>> {
    let Ok(login) = name(employee_id.trim()) else {
        return Ok(None);
    };
    c.db.query_row(
        "SELECT name FROM principals WHERE kind='user' AND name=?",
        [&login],
        |row| row.get(0),
    )
    .optional()
}

fn resolve_login(c: &Ctx, site: &str, x: &SiteUserRequest) -> R<(String, &'static str)> {
    if !x.login.is_empty() {
        return Ok((name(&x.login)?, "confirmed"));
    }
    if let Some(login) =
        c.db.query_row(
            "SELECT login FROM site_accounts WHERE integration_id=? AND user_id=?",
            params![site, x.user_id],
            |row| row.get(0),
        )
        .optional()?
    {
        return Ok((login, "provisioned"));
    }
    let employee = employee_login(c, &x.employee_id)?;
    if !x.email.is_empty() {
        let email = crate::account_email::normalize(&x.email)?;
        // 默认 verified 标志不足以证明持有当前邮箱，必须已经完成验证动作。
        if let Some((login, verified)) =
            c.db.query_row(
                "SELECT e.login, e.verified AND NOT e.placeholder AND EXISTS(
              SELECT 1 FROM account_email_actions a WHERE a.login=e.login AND a.email=e.email
              AND a.kind='verify' AND a.consumed_at>0)
             FROM account_emails e WHERE e.email=?",
                [&email],
                |row| Ok((row.get(0)?, row.get::<_, bool>(1)?)),
            )
            .optional()?
        {
            // 工号独立命中时无需依赖邮箱证明。两条线索指向不同账号必须停止。
            if let Some(employee) = employee {
                ensure!(
                    employee == login,
                    Status::already_exists("identity conflict")
                );
                return Ok((login, "employee_id"));
            }
            ensure!(
                verified,
                Status::already_exists("manual confirmation required")
            );
            return Ok((login, "email"));
        }
    }
    if let Some(login) = employee {
        return Ok((login, "employee_id"));
    }
    ensure!(
        x.display_name.len() <= 512 && !x.display_name.chars().any(char::is_control),
        bad("display name")
    );
    let login = format!("codehub-{}", id());
    c.db.execute(
        "INSERT INTO principals(name,kind,display) VALUES(?,'user',?)",
        params![login, x.display_name],
    )?;
    crate::account_email::assign_placeholder(c.db, &login)?;
    c.db.execute(
        "INSERT INTO site_accounts(integration_id,user_id,login) VALUES(?,?,?)",
        params![site, x.user_id, login],
    )?;
    c.access_log("site.provisioned", "")?;
    Ok((login, "provisioned"))
}

fn user_row(row: &Row) -> R<SiteUser> {
    Ok(SiteUser {
        user_id: row.get(0)?,
        login: row.get(1)?,
        match_type: row.get(2)?,
    })
}

pub(crate) fn list_site_user_mappings(c: &Ctx, x: SiteUserQuery) -> R<SiteUsers> {
    let site = integration(c)?;
    if !x.after.is_empty() {
        subject(&x.after)?;
    }
    let size = limit(x.limit);
    let mut users = list(
        c.db,
        "SELECT user_id,login,match_type FROM site_user_mappings WHERE integration_id=? AND user_id>? ORDER BY user_id LIMIT ?",
        params![site, x.after, size + 1],
        user_row,
    )?;
    let next_cursor = if users.len() > size as usize {
        users.pop();
        users.last().unwrap().user_id.clone()
    } else {
        String::new()
    };
    Ok(SiteUsers { users, next_cursor })
}

fn put_user(c: &Ctx, x: SiteUserRequest) -> R<SiteUser> {
    let site = integration(c)?;
    subject(&x.user_id)?;
    if let Some(row)=c.db.query_row(
        "SELECT user_id,login,match_type FROM site_user_mappings WHERE integration_id=? AND user_id=?",
        params![site,x.user_id],user_row
    ).optional()? {
        ensure!(x.login.is_empty() || row.login==name(&x.login)?,Status::already_exists("site account already bound"));
        active(c,&row.login)?;
        return Ok(row);
    }
    let (login, match_type) = resolve_login(c, &site, &x)?;
    active(c, &login)?;
    // 已供给的托管账号只能复用到最初的外部主体，不能通过管理员确认转交给其他人。
    ensure!(!c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM site_accounts WHERE login=? AND (integration_id<>? OR user_id<>?))",
        params![login,site,x.user_id],|r|r.get::<_,bool>(0))?,Status::already_exists("managed account belongs to another subject"));
    c.db.execute("INSERT INTO site_user_mappings(id,integration_id,user_id,login,match_type) VALUES(?,?,?,?,?)",
        params![id(),site,x.user_id,login,match_type])?;
    c.event(
        "",
        "site.user_bound",
        &encode(&(&site, &x.user_id, &login, match_type))?,
        0,
    )?;
    Ok(SiteUser {
        user_id: x.user_id,
        login,
        match_type: match_type.into(),
    })
}

pub(crate) fn resolve_site_user(c: &Ctx, x: SiteUserRequest) -> R<SiteUser> {
    ensure!(x.login.is_empty(), bad("unexpected login"));
    put_user(c, x)
}

pub(crate) fn bind_site_user(c: &Ctx, x: SiteUserRequest) -> R<SiteUser> {
    ensure!(
        !x.login.is_empty() && x.email.is_empty() && x.employee_id.is_empty(),
        bad("expected confirmed login")
    );
    put_user(c, x)
}

pub(crate) fn unbind_site_user(c: &Ctx, x: SiteUserRequest) -> R<SiteUser> {
    ensure!(x.employee_id.is_empty(), bad("unexpected employee id"));
    let site = integration(c)?;
    subject(&x.user_id)?;
    let login = name(&x.login)?;
    if let Some((mapping, current)) =
        c.db.query_row(
            "SELECT id,login FROM site_user_mappings WHERE integration_id=? AND user_id=?",
            params![site, x.user_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?
    {
        ensure!(login == current, stale());
        crate::git::check_revocation(c, &login)?;
        c.db.execute(
            "DELETE FROM tokens WHERE id IN (SELECT id FROM site_user_tokens WHERE mapping=?)",
            [&mapping],
        )?;
        c.db.execute("DELETE FROM site_user_mappings WHERE id=?", [&mapping])?;
        c.event(
            "",
            "site.user_unbound",
            &encode(&(&site, &x.user_id, &login))?,
            0,
        )?;
    }
    Ok(SiteUser {
        user_id: x.user_id,
        login,
        match_type: "unlinked".into(),
    })
}

fn mapping_id(c: &Ctx, user: &str, login: &str) -> R<String> {
    let site = integration(c)?;
    subject(user)?;
    c.db.query_row(
        "SELECT id FROM site_user_mappings WHERE integration_id=? AND user_id=? AND login=?",
        params![site, user, login],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(denied)
}

pub(crate) fn created_by_site(c: &Ctx, repo: &str) -> R<bool> {
    if !is_manager(c) {
        return Ok(false);
    }
    c.db.query_row("SELECT EXISTS(SELECT 1 FROM site_projects p JOIN tokens t ON p.integration_id=t.name WHERE t.id=? AND p.repo=?)",
        params![c.token,repo],|r|r.get(0))
}

pub(crate) fn record_project(c: &Ctx, repo: &str) -> R<()> {
    if c.mapped() {
        ensure!(
            c.db.execute(
                "INSERT INTO site_projects(repo,integration_id) SELECT ?,m.integration_id FROM site_user_mappings m
                 JOIN site_user_tokens t ON t.mapping=m.id WHERE t.id=?",
                params![repo,c.token],
            )? == 1,
            denied()
        );
    }
    Ok(())
}

// 只管理站点创建或签发人有仓库管理权的项目。撤销时不影响原生授权。
pub(crate) fn sync_project_member(c: &Ctx, x: SiteProjectMember) -> R<Empty> {
    let mapping = mapping_id(c, &x.user_id, &x.login)?;
    ensure!((0..=5).contains(&x.role), bad("project role"));
    let target = c.lookup(&x.repo)?;
    ensure!(target.id == x.repo && target.owner == x.owner, denied());
    if x.role > 0 {
        ensure!(target.deleted == 0, absent());
        if !created_by_site(c, &x.repo)? {
            let issuer = Ctx {
                user: c.user.clone(),
                cap: 5,
                ..auth(c.db, c.root, "")?
            };
            issuer.repo(&x.repo, 5)?;
        }
        ensure!(!target.archived, blocked("archived"));
        active(c, &x.login)?;
    }
    let old: Option<i64> =
        c.db.query_row(
            "SELECT role FROM site_project_members WHERE mapping=? AND repo=?",
            params![mapping, x.repo],
            |r| r.get(0),
        )
        .optional()?;
    if old.unwrap_or(0) == x.role {
        return Ok(Empty {});
    }
    c.writable(&x.repo)?;
    c.db.execute("DELETE FROM tokens WHERE repo=? AND id IN (SELECT id FROM site_user_tokens WHERE mapping=?)",
        params![x.repo,mapping])?;
    if x.role == 0 {
        c.db.execute(
            "DELETE FROM site_project_members WHERE mapping=? AND repo=?",
            params![mapping, x.repo],
        )?;
    } else {
        c.db.execute(
            "INSERT INTO site_project_members(mapping,repo,role) VALUES(?,?,?)
          ON CONFLICT(mapping,repo) DO UPDATE SET role=excluded.role",
            params![mapping, x.repo, x.role],
        )?;
    }
    c.event(
        &x.repo,
        "site.member_changed",
        &encode(&(&x.login, x.role))?,
        0,
    )?;
    Ok(Empty {})
}

fn validate_request(role: i64, scopes: &[String]) -> R<()> {
    ensure!(
        (1..=5).contains(&role) && (1..=16).contains(&scopes.len()),
        bad("mapping scope")
    );
    for (i, scope) in scopes.iter().enumerate() {
        ensure!(!scopes[..i].contains(scope), bad("duplicate scope"));
        let minimum = match scope.as_str() {
            "code:read" | "git:read" | "issues:read" | "reviews:read" | "releases:read"
            | "members:read" | "repository:read" | "archive:read" | "policy:read"
            | "webhooks:read" => 1,
            "issues:write" => 2,
            "code:write" | "git:write" | "reviews:write" => 3,
            "releases:write" | "repository:write" => 4,
            "members:write" | "policy:write" | "webhooks:write" => 5,
            _ => return Err(denied()),
        };
        ensure!(role >= minimum, denied());
    }
    Ok(())
}

fn check_grant(c: &Ctx, owner: &str, mapping: &str) -> R<()> {
    if c.scope.is_empty() {
        ensure!(
            c.cap == 5
                && c.permissions == ["repository:create"]
                && name(owner)? == owner
                && crate::identity::owns(c, owner)?,
            denied()
        );
    } else {
        validate_request(c.cap, &c.permissions)?;
        // 原生角色可能高于本站点所授角色。它不能扩大本站点可换发的操作范围。
        let approved: i64 =
            c.db.query_row(
                "SELECT role FROM site_project_members WHERE mapping=? AND repo=?",
                params![mapping, c.scope],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        ensure!(approved >= c.cap, denied());
        let mut repo = c.lookup(&c.scope)?;
        ensure!(repo.id == c.scope && repo.owner == owner, denied());
        ensure!(repo.deleted == 0, absent());
        if c.cap > 1 {
            ensure!(!repo.archived, blocked("archived"));
        }
        c.access_with_site_role(&mut repo, approved)?;
        ensure!(repo.role >= c.cap, denied());
    }
    Ok(())
}

pub(crate) fn exchange_user_token(c: &Ctx, x: UserTokenRequest) -> R<Credential> {
    let mapping = mapping_id(c, &x.user_id, &x.login)?;
    active(c, &x.login)?;
    let user = Ctx {
        user: x.login.clone(),
        scope: x.repo.clone(),
        cap: x.role,
        permissions: x.scopes.clone(),
        ..auth(c.db, c.root, "")?
    };
    check_grant(&user, &x.owner, &mapping)?;
    let mut value = crate::identity::credential(60, false)?;
    value.id.insert_str(0, TOKEN_PREFIX);
    if c.token_expires != 0 {
        value.expires = value.expires.min(c.token_expires);
    }
    c.db.execute(
        "DELETE FROM tokens WHERE substr(id,1,5)='site:' AND expires<=?",
        [&now()],
    )?;
    c.db.execute("INSERT INTO tokens(id,digest,login,repo,role,expires,service,name) VALUES(?,?,?,?,?,?,FALSE,'site-user')",
        params![value.id,hash(&value.token),x.login,x.repo,x.role,value.expires])?;
    c.db.execute(
        "INSERT INTO token_scopes(id,scopes) VALUES(?,?)",
        params![value.id, x.scopes.join(",")],
    )?;
    c.db.execute(
        "INSERT INTO site_user_tokens(id,issuer_token,mapping,owner) VALUES(?,?,?,?)",
        params![value.id, c.token, mapping, x.owner],
    )?;
    c.access_log("site.exchanged", &x.repo)?;
    Ok(value)
}

pub(crate) fn check_create(c: &Ctx, owner: &str) -> R<()> {
    ensure!(
        c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM site_user_tokens WHERE id=? AND owner=?)",
            params![c.token, owner],
            |r| r.get::<_, bool>(0)
        )?,
        denied()
    );
    c.require("repository:create")
}

impl Ctx<'_> {
    // 只有已通过站点身份校验的管理令牌才允许零到期时间。
    pub(crate) fn token_active(&self) -> bool {
        self.token_expires > now() || (self.token_expires == 0 && is_manager(self))
    }

    pub(crate) fn mapped(&self) -> bool {
        self.token.starts_with(TOKEN_PREFIX)
    }

    pub(crate) fn receipt_actor(&self) -> R<String> {
        if !self.mapped() {
            return Ok(self.token.clone());
        }
        let (mapping, owner) = self.db.query_row(
            "SELECT mapping,owner FROM site_user_tokens WHERE id=?",
            [&self.token],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )?;
        let mut scopes = self.permissions.clone();
        scopes.sort_unstable();
        Ok(format!(
            "{TOKEN_PREFIX}{}",
            hash(encode(&(mapping, owner, &self.scope, self.cap, scopes))?)
        ))
    }

    pub(crate) fn verify_mapping(&self) -> R<()> {
        if !self.mapped() {
            if is_manager(self) {
                integration(self)?;
            }
            return Ok(());
        }
        ensure!(!self.service && self.token_expires > now(), unauth());
        let (issuer, site, owner, mapping) = self
            .db
            .query_row(
                "SELECT u.issuer_token,m.integration_id,u.owner,u.mapping FROM site_user_tokens u
             JOIN site_user_mappings m ON m.id=u.mapping WHERE u.id=? AND m.login=?",
                params![self.token, self.user],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(unauth)?;
        ensure!(site_id(self, &issuer)?.as_ref() == Some(&site), unauth());
        check_grant(self, &owner, &mapping)
    }
}

pub(crate) fn authorize_method(c: &Ctx, method: &str) -> R<()> {
    if matches!(
        method,
        "get_token_identity" | "get_capabilities" | "get_operation_receipt"
    ) {
        return Ok(());
    }
    if c.scope.is_empty() {
        ensure!(method == "create_repository", denied());
        return Ok(());
    }
    ensure!(
        matches!(
            method,
            "get_repository"
                | "update_repository"
                | "delete_repository"
                | "compare_versions"
                | "read_code"
                | "commit_file"
                | "commit_files"
                | "change_ref"
                | "apply_commit"
                | "list_collaborators"
                | "set_collaborator"
                | "set_rules"
                | "get_ref_policy"
                | "list_ref_rules"
                | "set_ref_rule"
                | "list_webhooks"
                | "create_webhook"
                | "update_webhook"
                | "delete_webhook"
                | "create_issue"
                | "update_item"
                | "get_item"
                | "list_items"
                | "comment"
                | "delete_comment"
                | "resolve_discussion"
                | "list_comment_page"
                | "set_assignees"
                | "list_comments"
                | "create_merge_request"
                | "review"
                | "unapprove"
                | "list_reviews"
                | "list_review_page"
                | "list_review_history"
                | "merge_status"
                | "merge_with"
                | "create_release"
                | "update_release"
                | "delete_release"
                | "get_release"
                | "list_releases"
        ),
        denied()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_verified_current_account_email_can_match() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        let c = Ctx {
            user: "bob".into(),
            cap: 5,
            ..auth(&db, root.path(), "")?
        };
        db.execute("INSERT INTO principals(name,kind) VALUES('bob','user')", [])?;
        crate::account_email::create(&db, "bob", "bob@example.org")?;
        let request = SiteUserRequest {
            email: " BOB@Example.org ".into(),
            ..Default::default()
        };
        assert!(resolve_login(&c, "example", &request).is_err());
        db.execute(
            "INSERT INTO account_email_actions(digest,login,kind,email,sealed,expires_at,created_at)
             VALUES('test','bob','verify','bob@example.org','',10,1)",
            [],
        )?;
        assert!(resolve_login(&c, "example", &request).is_err());
        db.execute("UPDATE account_email_actions SET consumed_at=2", [])?;
        assert_eq!(
            resolve_login(&c, "example", &request)?,
            ("bob".into(), "email")
        );
        for email in ["changed@example.org", "bob@example.org"] {
            crate::account_email::update_account_email(
                &c,
                AccountEmail {
                    email: email.into(),
                    ..Default::default()
                },
            )?;
        }
        assert!(resolve_login(&c, "example", &request).is_err());
        Ok(())
    }
}
