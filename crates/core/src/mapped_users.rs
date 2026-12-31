// [INPUT]: 实例管理员明确签发的单仓服务凭据、受信平台用户和本次操作
// [OUTPUT]: 委托能力探测、源内一对一映射、无密码托管账号与短期单仓用户身份
// [POS]: 映射、撤销和换发在全局事务中串行，实际调用继续核验原始授权和仓库策略
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;

const DELEGATE: &str = "identity:delegate";
const TOKEN_PREFIX: &str = "mapped:";

fn exact_scopes(scopes: &[String]) -> bool {
    scopes.len() == 2
        && scopes.iter().any(|s| s == DELEGATE)
        && scopes.iter().any(|s| s == "code:read")
}

pub(crate) fn validate_mint(c: &Ctx, spec: &TokenSpec) -> R<()> {
    if spec.scopes.iter().any(|s| s == DELEGATE) {
        ensure!(
            c.admin
                && spec.service
                && spec.role == 1
                && !spec.repo.is_empty()
                && exact_scopes(&spec.scopes),
            denied()
        );
    }
    Ok(())
}

pub(crate) fn validate_rotation(c: &Ctx, previous: &str) -> R<()> {
    let scopes: Option<String> =
        c.db.query_row(
            "SELECT scopes FROM token_scopes WHERE id=?",
            [&previous],
            |row| row.get(0),
        )
        .optional()?;
    if scopes.is_some_and(|s| s.split(',').any(|scope| scope == DELEGATE)) {
        ensure!(c.admin, denied());
    }
    Ok(())
}

fn check_issuer(c: &Ctx, issuer: &str, repo: &str, owner: &str) -> R<()> {
    ensure!(c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM principals WHERE name=? AND kind='user' AND admin AND NOT disabled)",
        [&issuer], |r| r.get::<_,bool>(0))?, denied());
    // 实例管理权本身不授予仓库权限。必须保留签发服务凭据时所需的仓库管理权。
    let actor = Ctx {
        user: issuer.into(),
        cap: 5,
        ..auth(c.db, c.root, "")?
    };
    let target = actor.repo(repo, 1)?;
    ensure!(
        target.id == repo && target.owner == owner && target.role == 5,
        denied()
    );
    Ok(())
}

fn delegate_credential(c: &Ctx) -> bool {
    c.service
        && c.cap == 1
        && !c.scope.is_empty()
        && c.token_expires > now()
        && exact_scopes(&c.permissions)
}

pub(crate) fn can_delegate(c: &Ctx, target: &Repository) -> R<bool> {
    if !delegate_credential(c) || c.scope != target.id {
        return Ok(false);
    }
    check_issuer(c, &c.user, &target.id, &target.owner)?;
    Ok(true)
}

fn authorize(c: &Ctx, repo: &str, owner: &str, source: &str, user: &str) -> R<()> {
    ensure!(delegate_credential(c) && c.scope == repo, denied());
    for value in [source, user] {
        ensure!(
            (1..=128).contains(&value.len())
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
            bad("mapping identifier")
        );
    }
    check_issuer(c, &c.user, repo, owner)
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

fn resolve_login(c: &Ctx, x: &MappedUserRequest) -> R<(String, &'static str)> {
    if !x.login.is_empty() {
        return Ok((name(&x.login)?, "confirmed"));
    }
    if !x.email.is_empty() {
        let email = crate::account_email::normalize(&x.email)?;
        // 旧版本默认 verified=true。必须有当前邮箱实际完成验证的证据。
        if let Some((login, verified)) =
            c.db.query_row(
                "SELECT e.login, e.verified AND NOT e.placeholder AND EXISTS(
              SELECT 1 FROM account_email_actions a WHERE a.login=e.login AND a.email=e.email
              AND a.kind='verify' AND a.consumed_at>0)
             FROM account_emails e WHERE e.email=?",
                [&email],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?
        {
            ensure!(
                verified,
                Status::already_exists("manual confirmation required")
            );
            return Ok((login, "email"));
        }
    }
    ensure!(x.provision, absent());
    // 仓库 ID 不随组织或仓库改名变化。owner 另由每次调用实时校验。
    let subject = hash(encode(&(&c.user, &x.repo, &x.source_id, &x.user_id))?);
    if let Some(login) =
        c.db.query_row(
            "SELECT login FROM provisioned_users WHERE subject=?",
            [&subject],
            |r| r.get(0),
        )
        .optional()?
    {
        return Ok((login, "provisioned"));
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
        "INSERT INTO provisioned_users(subject,login) VALUES(?,?)",
        params![subject, login],
    )?;
    c.access_log("identity.provisioned", &x.repo)?;
    Ok((login, "provisioned"))
}

pub(crate) fn resolve_mapped_user(c: &Ctx, x: MappedUserRequest) -> R<MappedUser> {
    authorize(c, &x.repo, &x.owner, &x.source_id, &x.user_id)?;
    let current = c.db.query_row(
        "SELECT id,login,match_type FROM mapped_users WHERE issuer=? AND repo=? AND owner=? AND source_id=? AND user_id=?",
        params![c.user,x.repo,x.owner,x.source_id,x.user_id],
        |r| Ok((r.get::<_,String>(0)?,MappedUser{login:r.get(1)?,match_type:r.get(2)?}))
    ).optional()?;
    if x.unlink {
        let login = name(&x.login)?;
        if let Some((id, row)) = current {
            ensure!(row.login == login, stale());
            c.db.execute(
                "DELETE FROM tokens WHERE id IN (SELECT id FROM mapped_tokens WHERE mapping=?)",
                [&id],
            )?;
            c.db.execute("DELETE FROM mapped_users WHERE id=?", [&id])?;
            c.event(&x.repo, "identity.unlinked", &login, 0)?;
        }
        return Ok(MappedUser {
            login,
            match_type: "unlinked".into(),
        });
    }
    if let Some((_, row)) = current {
        ensure!(x.login.is_empty() || row.login == name(&x.login)?, stale());
        active(c, &row.login)?;
        return Ok(row);
    }
    let (login, match_type) = resolve_login(c, &x)?;
    active(c, &login)?;
    c.db.execute(
        "INSERT INTO mapped_users(id,issuer,repo,owner,source_id,user_id,login,match_type) VALUES(?,?,?,?,?,?,?,?)",
        params![id(), c.user, x.repo, x.owner, x.source_id, x.user_id, login, match_type],
    )?;
    c.event(&x.repo, "identity.mapped", &login, 0)?;
    Ok(MappedUser {
        login,
        match_type: match_type.into(),
    })
}

fn validate_request(role: i64, scopes: &[String]) -> R<()> {
    ensure!(
        (1..=5).contains(&role) && (1..=16).contains(&scopes.len()),
        bad("mapping scope")
    );
    for (i, scope) in scopes.iter().enumerate() {
        ensure!(!scopes[..i].contains(scope), bad("duplicate scope"));
        let minimum = match scope.as_str() {
            "code:read" | "issues:read" | "reviews:read" | "releases:read" | "members:read"
            | "repository:read" | "archive:read" | "issues:write" => 1,
            "code:write" | "reviews:write" => 3,
            "releases:write" => 4,
            "repository:write" => 5,
            _ => return Err(denied()),
        };
        ensure!(role >= minimum, denied());
    }
    Ok(())
}

pub(crate) fn exchange_mapped_token(c: &Ctx, x: MappedTokenRequest) -> R<Credential> {
    authorize(c, &x.repo, &x.owner, &x.source_id, &x.user_id)?;
    validate_request(x.role, &x.scopes)?;
    let mapping: String = c.db.query_row(
        "SELECT id FROM mapped_users WHERE issuer=? AND repo=? AND owner=? AND source_id=? AND user_id=? AND login=?",
        params![c.user,x.repo,x.owner,x.source_id,x.user_id,x.login], |r| r.get(0),
    ).optional()?.ok_or_else(denied)?;
    active(c, &x.login)?;
    // 原生令牌 ID 为 32 位十六进制。独立前缀使关联记录丢失时也无法退回原生令牌。
    let mut value = crate::identity::credential(60);
    value.id.insert_str(0, TOKEN_PREFIX);
    value.expires = value.expires.min(c.token_expires);
    c.db.execute(
        "DELETE FROM tokens WHERE substr(id,1,7)='mapped:' AND expires<=?",
        [&now()],
    )?;
    c.db.execute(
        "INSERT INTO tokens(id,digest,login,repo,role,expires,service,name) VALUES(?,?,?,?,?,?,FALSE,'mapped')",
        params![value.id,hash(&value.token),x.login,x.repo,x.role,value.expires],
    )?;
    c.db.execute(
        "INSERT INTO token_scopes(id,scopes) VALUES(?,?)",
        params![value.id, x.scopes.join(",")],
    )?;
    c.db.execute(
        "INSERT INTO mapped_tokens(id,issuer_token,mapping) VALUES(?,?,?)",
        params![value.id, c.token, mapping],
    )?;
    c.access_log("identity.delegated", &x.repo)?;
    Ok(value)
}

impl Ctx<'_> {
    pub(crate) fn mapped(&self) -> bool {
        self.token.starts_with(TOKEN_PREFIX)
    }

    // 短期凭据每次换发。只让同一映射下角色和授权一致的重试共享回执。
    pub(crate) fn receipt_actor(&self) -> R<String> {
        if !self.mapped() {
            return Ok(self.token.clone());
        }
        let mapping: String = self.db.query_row(
            "SELECT mapping FROM mapped_tokens WHERE id=?",
            [&self.token],
            |r| r.get(0),
        )?;
        let mut scopes = self.permissions.clone();
        scopes.sort_unstable();
        Ok(format!(
            "{TOKEN_PREFIX}{}",
            hash(encode(&(mapping, self.cap, scopes))?)
        ))
    }

    pub(crate) fn verify_mapping(&self) -> R<()> {
        if !self.mapped() {
            return Ok(());
        }
        ensure!(
            !self.service && !self.scope.is_empty() && self.token_expires > now(),
            unauth()
        );
        validate_request(self.cap, &self.permissions)?;
        let (issuer,owner) = self.db.query_row(
            "SELECT m.issuer,m.owner FROM mapped_tokens mt JOIN mapped_users m ON m.id=mt.mapping
               JOIN tokens t ON t.id=mt.issuer_token JOIN token_scopes s ON s.id=t.id
             WHERE mt.id=? AND m.login=? AND m.repo=? AND m.issuer=t.login AND t.repo=m.repo
               AND t.service AND t.role=1 AND t.expires>? AND s.scopes IN ('code:read,identity:delegate','identity:delegate,code:read')",
            params![self.token,self.user,self.scope,now()],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))
        ).optional()?.ok_or_else(unauth)?;
        check_issuer(self, &issuer, &self.scope, &owner)
    }
}

// 委托只开放平台已经实现的单仓操作。原生 API 增加同名 scope 的方法时不会自动放行。
pub(crate) fn authorize_method(method: &str) -> R<()> {
    ensure!(
        matches!(
            method,
            "get_token_identity"
                | "get_capabilities"
                | "get_repository"
                | "get_operation_receipt"
                | "compare_versions"
                | "read_code"
                | "commit_file"
                | "commit_files"
                | "change_ref"
                | "apply_commit"
                | "list_collaborators"
                | "delete_repository"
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
        let request = MappedUserRequest {
            email: " BOB@Example.org ".into(),
            provision: true,
            ..Default::default()
        };
        assert!(resolve_login(&c, &request).is_err());
        db.execute(
            "INSERT INTO account_email_actions(digest,login,kind,email,sealed,expires_at,created_at)
             VALUES('test','bob','verify','bob@example.org','',10,1)",
            [],
        )?;
        assert!(resolve_login(&c, &request).is_err());
        db.execute("UPDATE account_email_actions SET consumed_at=2", [])?;
        assert_eq!(resolve_login(&c, &request)?, ("bob".into(), "email"));
        for email in ["changed@example.org", "bob@example.org"] {
            crate::account_email::update_account_email(
                &c,
                AccountEmail {
                    email: email.into(),
                    ..Default::default()
                },
            )?;
        }
        assert!(resolve_login(&c, &request).is_err());
        Ok(())
    }
}
