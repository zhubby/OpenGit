// [INPUT]: 用户、唯一账号邮箱、团队、邀请、令牌表和仓库保护规则
// [OUTPUT]: 实例指纹、随机头像与批量头像查询、当前令牌身份、组织成员、令牌生命周期、密码认证共用签发、服务令牌轮换和必需检查迁移
// [POS]: 登录凭证只返回一次，权限每次重新计算，声明专用导入授权能力
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use ring::hmac;

fn instance_fingerprint(c: &Ctx) -> R<String> {
    Ok(hash(format!("opengit.v1:{}", setting(c.db, "epoch")?)))
}

pub fn get_token_identity(c: &Ctx, _: Empty) -> R<TokenIdentity> {
    ensure!(!c.token.is_empty(), unauth());
    Ok(TokenIdentity {
        login: c.user.clone(),
        service: c.service,
        role: c.cap,
        scopes: c.permissions.clone(),
        repo: c.scope.clone(),
        instance_fingerprint: instance_fingerprint(c)?,
        capabilities: if c.token_expires > now() {
            crate::security::capabilities(c, c.cap, true)
        } else {
            Vec::new()
        },
        token_status: if c.token_expires > now() {
            "active"
        } else {
            "expired"
        }
        .into(),
        token_expires: c.token_expires,
    })
}

pub fn get_capabilities(c: &Ctx, x: CapabilityQuery) -> R<CapabilitySet> {
    let repo = if x.repo.trim().is_empty() {
        String::new()
    } else {
        c.repo(&x.repo, 1)?.id
    };
    let role = if repo.is_empty() {
        c.cap
    } else {
        c.repo(&repo, 1)?.role
    };
    let instance_level = repo.is_empty();
    Ok(CapabilitySet {
        protocol_version: "opengit.v1".into(),
        instance_fingerprint: instance_fingerprint(c)?,
        repo,
        role,
        scopes: c.permissions.clone(),
        capabilities: crate::security::capabilities(c, role, instance_level),
    })
}

pub fn get_operation_receipt(c: &Ctx, x: OperationReceiptQuery) -> R<OperationReceipt> {
    ensure!(!c.token.is_empty(), unauth());
    ensure!(
        (1..=128).contains(&x.method.len()) && (1..=128).contains(&x.key.len()),
        bad("operation receipt key")
    );
    let (fingerprint, repo, result): (String, String, Vec<u8>) = c.db.query_row(
        "SELECT digest,repo,result FROM requests WHERE actor=? AND method=? AND key=?",
        params![c.token, x.method, x.key],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let result_type = match x.method.as_str() {
        "create_repository"
        | "update_repository"
        | "transfer_repository"
        | "set_rules"
        | "fork_repository"
        | "sync_fork"
        | "restore_repository" => "opengit.v1.Repository",
        "delete_repository" | "purge_repository" | "set_collaborator" | "delete_webhook"
        | "delete_release" | "delete_asset" | "retry_merge" | "cancel_merge" | "comment"
        | "delete_comment" | "set_assignees" | "put_label" | "put_milestone" | "set_relation"
        | "delete_snippet" => "opengit.v1.Empty",
        "set_path_rule" => "opengit.v1.PathRule",
        "set_ref_rule" => "opengit.v1.RefRule",
        "create_webhook" | "update_webhook" => "opengit.v1.Webhook",
        "create_release" | "update_release" => "opengit.v1.Release",
        "merge"
        | "merge_with"
        | "create_issue"
        | "update_item"
        | "create_merge_request"
        | "cross_merge"
        | "refresh_cross_merge" => "opengit.v1.Item",
        "merge_preview" | "commit_file" | "commit_files" | "apply_commit" | "change_ref"
        | "restore_ref" => "opengit.v1.Commit",
        "review" => "opengit.v1.Decision",
        "report_check" => "opengit.v1.Check",
        "create_snippet" | "update_snippet" => "opengit.v1.Snippet",
        _ => "",
    };
    Ok(OperationReceipt {
        method: x.method,
        key: x.key,
        state: "committed".into(),
        repo,
        fingerprint,
        result,
        result_type: result_type.into(),
    })
}

pub fn health(c: &Ctx, _: Empty) -> R<HealthInfo> {
    Ok(HealthInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        ready: true,
        database: c.db.dialect("sqlite", "postgres").into(),
        schema_version: crate::migrations::CURRENT,
        import_empty_guard: true,
        repository_import: true,
        instance_fingerprint: instance_fingerprint(c)?,
        capabilities: crate::security::capabilities(c, c.cap, true),
        ..Default::default()
    })
}
fn credential(ttl: i64) -> Credential {
    Credential {
        token: format!("og_{}{}", id(), id()),
        id: id(),
        expires: now()
            + if ttl == 0 {
                90 * 86400
            } else {
                ttl.clamp(1, 365 * 86400)
            },
        rotation: None,
    }
}
pub(crate) fn issue(db: &Connection, login: &str, t: TokenSpec) -> R<Credential> {
    let value = credential(t.ttl);
    db.execute("INSERT INTO tokens(id,digest,login,repo,role,expires,service,name) VALUES(?,?,?,?,?,?,?,?)",params![value.id,hash(&value.token),login,t.repo,t.role,value.expires,t.service,t.name])?;
    crate::security::validate(&t.scopes)?;
    if !t.scopes.is_empty() {
        db.execute(
            "INSERT INTO token_scopes VALUES(?,?)",
            params![value.id, t.scopes.join(",")],
        )?;
    }
    Ok(value)
}
pub(crate) fn register(c: &Ctx, login: &str, email: &str, admin: bool) -> R<Credential> {
    c.db.execute(
        "INSERT INTO principals(name,kind,admin) VALUES(?,'user',?)",
        params![login, admin],
    )?;
    crate::account_email::create(c.db, login, email)?;
    c.event("", "registered", login, 0)?;
    issue(
        c.db,
        login,
        TokenSpec {
            role: 5,
            ..Default::default()
        },
    )
}
pub fn activate(c: &Ctx, x: Signup) -> R<Credential> {
    ensure!(
        c.db.execute(
            "DELETE FROM settings WHERE key='bootstrap' AND value=?",
            [&hash(x.secret)]
        )? == 1,
        unauth()
    );
    register(c, &name(&x.login)?, &x.email, true)
}
pub fn invite(c: &Ctx, x: Login) -> R<Credential> {
    ensure!(c.admin, denied());
    let login = name(&x.login)?;
    ensure!(
        !c.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM principals WHERE name=?)",
            [&login],
            |row| row.get::<_, bool>(0)
        )?,
        Status::already_exists("name")
    );
    let v = Credential {
        token: id(),
        id: login,
        expires: now() + 86400,
        rotation: None,
    };
    c.db.execute(
        "INSERT INTO invitations VALUES(?,?,?) ON CONFLICT(login) DO UPDATE SET digest=excluded.digest, expires=excluded.expires",
        params![v.id, hash(&v.token), v.expires],
    )?;
    c.event("", "invite", &v.id, 0)?;
    Ok(v)
}
pub fn accept_invite(c: &Ctx, x: Signup) -> R<Credential> {
    let login = name(&x.login)?;
    ensure!(
        c.db.execute(
            "DELETE FROM invitations WHERE login=? AND digest=? AND expires>?",
            params![login, hash(x.secret), now()]
        )? == 1,
        unauth()
    );
    register(c, &login, &x.email, false)
}
fn user_row(r: &Row) -> R<User> {
    Ok(User {
        login: r.get(0)?,
        display: r.get(1)?,
        disabled: r.get(2)?,
        admin: r.get(3)?,
        avatar_seed: r.get(4)?,
    })
}
pub fn profile(c: &Ctx, x: User) -> R<User> {
    let login = if x.login.is_empty() {
        c.user.clone()
    } else {
        name(&x.login)?
    };
    if !x.display.is_empty() {
        c.unrestricted()?;
        ensure!(login == c.user, denied());
        c.db.execute(
            "UPDATE principals SET display=? WHERE name=?",
            params![x.display, login],
        )?;
    }
    c.db.query_row(
        "SELECT name,display,disabled,admin,coalesce(a.seed,'') FROM principals LEFT JOIN user_avatars a ON a.login=principals.name WHERE kind='user' AND name=?",
        [&login],
        user_row,
    )
}
pub fn randomize_avatar(c: &Ctx, _: Empty) -> R<User> {
    c.unrestricted()?;
    c.db.execute(
        "INSERT INTO user_avatars(login,seed) VALUES(?,?) ON CONFLICT(login) DO UPDATE SET seed=excluded.seed",
        params![c.user, id()],
    )?;
    profile(c, User::default())
}

pub fn get_avatars(c: &Ctx, input: AvatarQuery) -> R<AvatarSeeds> {
    c.unrestricted()?;
    ensure!(input.logins.len() <= 200, bad("too many logins"));
    let logins = input
        .logins
        .iter()
        .map(|login| name(login))
        .collect::<R<Vec<_>>>()?;
    let query = c.db.dialect(
        "SELECT login,seed FROM user_avatars WHERE login IN (SELECT value FROM json_each(?))",
        "SELECT login,seed FROM user_avatars WHERE login IN (SELECT jsonb_array_elements_text(?::jsonb))",
    );
    let rows = c.db.rows(query, params![encode(&logins)?], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    Ok(AvatarSeeds {
        seeds: rows.into_iter().collect(),
    })
}

pub fn list_users(c: &Ctx, x: Page) -> R<Users> {
    c.unrestricted()?;
    Ok(Users {
        users: list(
            c.db,
            c.db.dialect("SELECT name,display,disabled,admin,coalesce(a.seed,'') FROM principals LEFT JOIN user_avatars a ON a.login=principals.name WHERE kind='user' AND instr(name,?) ORDER BY name LIMIT ? OFFSET ?","SELECT name,display,disabled,admin,coalesce(a.seed,'') FROM principals LEFT JOIN user_avatars a ON a.login=principals.name WHERE kind='user' AND strpos(name,?)>0 ORDER BY name LIMIT ? OFFSET ?"),
            params![x.query, limit(x.limit), x.after],
            user_row,
        )?,
    })
}
pub fn set_disabled(c: &Ctx, x: User) -> R<Empty> {
    ensure!(c.admin && x.login != c.user, denied());
    ensure!(
        c.db.execute(
            "UPDATE principals SET disabled=? WHERE name=? AND kind='user'",
            params![x.disabled, x.login]
        )? == 1,
        absent()
    );
    if x.disabled {
        crate::git::check_revocation(c, &x.login)?;
        owners(c)?;
        c.db.execute("DELETE FROM tokens WHERE login=?", [&x.login])?;
        c.db.execute("DELETE FROM ssh_keys WHERE login=?", [&x.login])?;
    }
    c.event(
        "",
        if x.disabled { "disabled" } else { "enabled" },
        &x.login,
        0,
    )?;
    Ok(Empty {})
}
pub fn mint_token(c: &Ctx, mut x: TokenSpec) -> R<Credential> {
    c.unrestricted()?;
    ensure!((1..=5).contains(&x.role), bad("token scope"));
    if x.service && x.repo.is_empty() {
        ensure!(c.admin, denied());
    }
    if !x.repo.is_empty() {
        x.repo = c.repo(&x.repo, if x.service { 5 } else { x.role })?.id;
    }
    let out = issue(c.db, &c.user, x)?;
    c.event("", "token.created", &out.id, 0)?;
    Ok(out)
}
pub fn list_tokens(c: &Ctx, _: Empty) -> R<Tokens> {
    c.unrestricted()?;
    Ok(Tokens {
        tokens: list(
            c.db,
            "SELECT t.id,repo,role,expires,service,name,last_used,coalesce(scopes,'') FROM tokens t LEFT JOIN token_scopes s ON t.id=s.id WHERE login=?",
            [&c.user],
            |r| {
                Ok(CredentialInfo {
                    id: r.get(0)?,
                    repo: r.get(1)?,
                    role: r.get(2)?,
                    expires: r.get(3)?,
                    service: r.get(4)?,
                    name: r.get(5)?,
                    last_used: r.get(6)?,
                    scopes: r
                        .get::<_, String>(7)?
                        .split_terminator(',')
                        .map(str::to_owned)
                        .collect(),
                })
            },
        )?,
    })
}
pub fn revoke_token(c: &Ctx, x: Key) -> R<Empty> {
    c.unrestricted()?;
    let user: String = c.db.query_row(
        "SELECT login FROM tokens WHERE id=? AND (login=? OR ?)",
        params![x.id, c.user, c.admin],
        |r| r.get(0),
    )?;
    crate::git::check_revocation(c, &user)?;
    ensure!(
        c.db.execute(
            "DELETE FROM tokens WHERE id=? AND (login=? OR ?)",
            params![x.id, c.user, c.admin]
        )? == 1,
        absent()
    );
    c.event("", "token.revoked", &x.id, 0)?;
    Ok(Empty {})
}

fn rotation_repo(c: &Ctx, previous: &str) -> R<Repository> {
    c.unrestricted()?;
    let repo: String = c.db.query_row(
        "SELECT repo FROM tokens WHERE id=? AND login=? AND service",
        params![previous, c.user],
        |row| row.get(0),
    )?;
    let repo = c.repo(&repo, 5)?;
    c.writable(&repo.id)?;
    Ok(repo)
}

// 预签发只返回一次密钥。确认前不写入令牌表，不能提前上报 CI 结果。
pub fn prepare_service_token_rotation(c: &Ctx, x: ServiceTokenRequest) -> R<Credential> {
    rotation_repo(c, &x.id)?;
    let mut value = credential(x.ttl);
    let mut rotation = ServiceTokenRotation {
        previous_id: x.id,
        id: value.id.clone(),
        expires: value.expires,
        confirm_before: (now() + 300).min(value.expires),
        digest: hash(&value.token),
        proof: vec![],
    };
    let key = &c.app.ok_or_else(denied)?.rotation_key;
    rotation.proof = hmac::sign(key, encode(&rotation)?.as_bytes())
        .as_ref()
        .to_vec();
    value.rotation = Some(rotation);
    Ok(value)
}

fn rebind_checks(checks: &mut [String], rotation: &ServiceTokenRotation) -> bool {
    let mut changed = false;
    for entry in checks {
        if let Some((issuer, name)) = entry.split_once('/')
            && issuer == rotation.previous_id
        {
            *entry = format!("{}/{name}", rotation.id);
            changed = true;
        }
    }
    changed
}

fn migrate_rules(c: &Ctx, mut repo: Repository, x: &ServiceTokenRotation) -> R<()> {
    // 仅改动命中的签发人。其他检查即使已经过期，也要保留原有阻塞状态。
    if let Some(rules) = repo.rules.as_mut()
        && rebind_checks(&mut rules.checks, x)
    {
        repo.version += 1;
        c.db.execute(
            "UPDATE repos SET body=? WHERE id=?",
            params![encode(&repo)?, repo.id],
        )?;
        c.event(
            &repo.id,
            "rules.changed",
            &format!("{}/{}", repo.owner, repo.name),
            0,
        )?;
    }
    let rules: Vec<RefRule> = jsons(c.db, "SELECT body FROM ref_rules WHERE repo=?", [&repo.id])?;
    for mut rule in rules {
        let head = rebind_checks(&mut rule.checks, x);
        let preview = rebind_checks(&mut rule.merge_checks, x);
        if head || preview {
            let body = encode(&rule)?;
            c.db.execute(
                "UPDATE ref_rules SET body=? WHERE repo=? AND pattern=?",
                params![body, repo.id, rule.pattern],
            )?;
            c.event(&repo.id, "ref_rule.changed", &body, 0)?;
        }
    }
    Ok(())
}

pub fn rotate_service_token(c: &Ctx, mut x: ServiceTokenRotation) -> R<Empty> {
    let proof = std::mem::take(&mut x.proof);
    let key = &c.app.ok_or_else(denied)?.rotation_key;
    hmac::verify(key, encode(&x)?.as_bytes(), &proof).map_err(|_| denied())?;
    ensure!(x.confirm_before > now(), blocked("rotation expired"));
    let repo = rotation_repo(c, &x.previous_id)?;
    // 直接从旧记录复制授权。新 ID 和摘要均须唯一，并拒绝历史检查记录。
    ensure!(
        c.db.execute(
            "INSERT INTO tokens(id,digest,login,repo,role,expires,service,name)
             SELECT ?,?,login,repo,role,?,service,name FROM tokens
             WHERE id=? AND login=? AND repo=? AND service
             AND NOT EXISTS (SELECT 1 FROM checks WHERE repo=? AND issuer=?)",
            params![
                x.id,
                x.digest,
                x.expires,
                x.previous_id,
                c.user,
                repo.id,
                repo.id,
                x.id
            ],
        )? == 1,
        stale()
    );
    c.db.execute(
        "INSERT INTO token_scopes(id,scopes) SELECT ?,scopes FROM token_scopes WHERE id=?",
        params![x.id, x.previous_id],
    )?;
    c.event("", "token.created", &x.id, 0)?;
    c.event(
        &repo.id,
        "token.rotated",
        &format!("{} -> {}", x.previous_id, x.id),
        0,
    )?;
    migrate_rules(c, repo, &x)?;
    revoke_token(c, Key { id: x.previous_id })
}

pub fn create_organization(c: &Ctx, mut x: Org) -> R<Org> {
    organization_scope(c, "members:write")?;
    x.name = name(&x.name)?;
    x.avatar_seed = if x.avatar_seed.is_empty() {
        id()
    } else {
        ensure_avatar_seed(&x.avatar_seed)?
    };
    c.db.execute(
        "INSERT INTO principals(name,kind,display) VALUES(?,'org',?)",
        params![x.name, x.description],
    )?;
    c.db.execute(
        "INSERT INTO members VALUES(?,?,'','owner')",
        params![x.name, c.user],
    )?;
    c.db.execute(
        "INSERT INTO organization_profiles(name,avatar_seed) VALUES(?,?)",
        params![x.name, x.avatar_seed],
    )?;
    c.event("", "org.created", &x.name, 0)?;
    Ok(x)
}
pub fn list_organizations(c: &Ctx, _: Empty) -> R<Orgs> {
    organization_scope(c, "members:read")?;
    Ok(Orgs {
        organizations: list(
            c.db,
            "SELECT p.name,p.display,coalesce(op.avatar_seed,'') FROM principals p JOIN members m ON p.name=m.org LEFT JOIN organization_profiles op ON op.name=p.name WHERE m.login=? AND m.team='' ORDER BY p.name",
            [&c.user],
            |r| {
                Ok(Org {
                    name: r.get(0)?,
                    description: r.get(1)?,
                    avatar_seed: r.get(2)?,
                })
            },
        )?,
    })
}

/// Instance-wide organization directory for a complete administrator.
pub(crate) fn admin_list_organizations(
    c: &Ctx,
    x: AdminOrganizationQuery,
) -> R<AdminOrganizations> {
    ensure!(c.admin, denied());
    ensure!(
        x.after.is_empty() || name(&x.after).is_ok(),
        bad("organization cursor")
    );
    ensure!(
        x.query.len() <= 200 && !x.query.contains('\0'),
        bad("organization query")
    );
    let after = x.after.to_ascii_lowercase();
    let query = x.query.to_ascii_lowercase();
    let rows: Vec<AdminOrganization> = list(
        c.db,
        c.db.dialect(
            "SELECT p.name,p.display,coalesce(op.avatar_seed,''),(SELECT count(*) FROM members m WHERE m.org=p.name AND m.team=''),(SELECT count(*) FROM repos r WHERE r.owner=p.name),(SELECT count(*) FROM projects pr WHERE pr.owner=p.name),coalesce((SELECT m.login FROM members m JOIN principals u ON u.name=m.login WHERE m.org=p.name AND m.team='' AND m.role='owner' AND NOT u.disabled ORDER BY m.login LIMIT 1),'') FROM principals p LEFT JOIN organization_profiles op ON op.name=p.name WHERE p.kind='org' AND p.name>?1 AND instr(lower(p.name||' '||coalesce(p.display,'')),?2)>0 ORDER BY p.name LIMIT ?3",
            "SELECT p.name,p.display,coalesce(op.avatar_seed,''),(SELECT count(*) FROM members m WHERE m.org=p.name AND m.team=''),(SELECT count(*) FROM repos r WHERE r.owner=p.name),(SELECT count(*) FROM projects pr WHERE pr.owner=p.name),coalesce((SELECT m.login FROM members m JOIN principals u ON u.name=m.login WHERE m.org=p.name AND m.team='' AND m.role='owner' AND NOT u.disabled ORDER BY m.login LIMIT 1),'') FROM principals p LEFT JOIN organization_profiles op ON op.name=p.name WHERE p.kind='org' AND p.name>$1 AND strpos(lower(p.name||' '||coalesce(p.display,'')),$2)>0 ORDER BY p.name LIMIT $3",
        ),
        params![after, query, limit(x.limit) + 1],
        |r| Ok(AdminOrganization {
            organization: Some(Org { name: r.get(0)?, description: r.get(1)?, avatar_seed: r.get(2)? }),
            members: r.get(3)?, repositories: r.get(4)?, projects: r.get(5)?, owner: r.get(6)?,
        }),
    )?;
    let page_size = limit(x.limit) as usize;
    let has_more = rows.len() > page_size;
    let mut organizations = rows;
    organizations.truncate(page_size);
    let next_after = if has_more {
        organizations
            .last()
            .and_then(|v| v.organization.as_ref())
            .map(|o| o.name.clone())
            .unwrap_or_default()
    } else {
        String::new()
    };
    Ok(AdminOrganizations {
        organizations,
        next_after,
    })
}

pub(crate) fn admin_get_organization(c: &Ctx, x: Org) -> R<AdminOrganization> {
    ensure!(c.admin, denied());
    let org = name(&x.name)?;
    c.db.query_row(
        "SELECT p.name,p.display,coalesce(op.avatar_seed,''),(SELECT count(*) FROM members m WHERE m.org=p.name AND m.team=''),(SELECT count(*) FROM repos r WHERE r.owner=p.name),(SELECT count(*) FROM projects pr WHERE pr.owner=p.name),coalesce((SELECT m.login FROM members m JOIN principals u ON u.name=m.login WHERE m.org=p.name AND m.team='' AND m.role='owner' AND NOT u.disabled ORDER BY m.login LIMIT 1),'') FROM principals p LEFT JOIN organization_profiles op ON op.name=p.name WHERE p.kind='org' AND p.name=?",
        [&org],
        |r| Ok(AdminOrganization {
            organization: Some(Org { name: r.get(0)?, description: r.get(1)?, avatar_seed: r.get(2)? }),
            members: r.get(3)?, repositories: r.get(4)?, projects: r.get(5)?, owner: r.get(6)?,
        }),
    )
}
fn ensure_avatar_seed(seed: &str) -> R<String> {
    ensure!(
        seed.len() == 32 && seed.bytes().all(|byte| byte.is_ascii_hexdigit()),
        bad("avatar seed")
    );
    Ok(seed.to_ascii_lowercase())
}
pub fn owns(c: &Ctx, owner: &str) -> R<bool> {
    Ok(c.user==owner||c.db.query_row("SELECT EXISTS(SELECT 1 FROM members WHERE org=? AND login=? AND role='owner' AND team='')",params![owner,c.user],|r|r.get::<_,bool>(0))?)
}
fn owners(c: &Ctx) -> R<()> {
    let missing:bool=c.db.query_row("SELECT EXISTS(SELECT 1 FROM principals o WHERE kind='org' AND NOT EXISTS (SELECT 1 FROM members JOIN principals ON login=name WHERE org=o.name AND team='' AND role='owner' AND NOT disabled))",[],|r|r.get(0))?;
    ensure!(!missing, blocked("last owner"));
    Ok(())
}
fn member(c: &Ctx, x: Member) -> R<Empty> {
    organization_scope(c, "members:write")?;
    crate::git::check_revocation(c, &x.login)?;
    ensure!(owns(c, &x.org)? && x.org != c.user, denied());
    ensure!(
        matches!(x.role.as_str(), "member" | "owner" | "remove"),
        bad("role")
    );
    c.db.query_row(
        "SELECT 1 FROM principals WHERE kind='user' AND name=?",
        [&x.login],
        |_| Ok(()),
    )?;
    if x.role == "remove" {
        c.db.execute(
            "DELETE FROM members WHERE org=?1 AND login=?2 AND (team=?3 OR ?3='')",
            params![x.org, x.login, x.team],
        )?;
        if x.team.is_empty() {
            c.db.execute(
                "DELETE FROM grants WHERE login=? AND repo IN (SELECT id FROM repos WHERE owner=?)",
                params![x.login, x.org],
            )?;
        }
    } else {
        if !x.team.is_empty() {
            ensure!(x.role == "member", bad("team role"));
            c.db.query_row(
                "SELECT 1 FROM members WHERE org=? AND login=? AND team=''",
                params![x.org, x.login],
                |_| Ok(()),
            )?;
        }
        c.db.execute(
            "INSERT INTO members VALUES(?,?,?,?) ON CONFLICT(org,login,team) DO UPDATE SET role=excluded.role",
            params![x.org, x.login, x.team, x.role],
        )?;
    }
    owners(c)?;
    c.event("", "membership", &encode(&x)?, 0)?;
    Ok(Empty {})
}
pub fn set_member(c: &Ctx, x: Member) -> R<Empty> {
    ensure!(x.team.is_empty(), bad("use SetTeamMember"));
    member(c, x)
}
pub fn set_team_member(c: &Ctx, mut x: Member) -> R<Empty> {
    x.team = name(&x.team)?;
    member(c, x)
}
pub fn list_members(c: &Ctx, x: Org) -> R<Members> {
    organization_scope(c, "members:read")?;
    c.db.query_row(
        "SELECT 1 FROM members WHERE org=? AND login=?",
        params![x.name, c.user],
        |_| Ok(()),
    )?;
    Ok(Members {
        members: list(
            c.db,
            "SELECT org,login,team,role FROM members WHERE org=? ORDER BY team,login",
            [&x.name],
            |r| {
                Ok(Member {
                    org: r.get(0)?,
                    login: r.get(1)?,
                    team: r.get(2)?,
                    role: r.get(3)?,
                })
            },
        )?,
    })
}

/// Organization membership is an instance-level SCM concern. A repository
/// token cannot change or enumerate memberships across repositories, and a
/// service token cannot impersonate a personal organization administrator.
pub(crate) fn organization_scope(c: &Ctx, permission: &str) -> R<()> {
    let minimum_role = if permission.ends_with(":write") { 5 } else { 1 };
    c.require(permission)?;
    ensure!(
        !c.user.is_empty()
            && c.scope.is_empty()
            && !c.service
            && c.cap >= minimum_role
            && (!c.permissions.is_empty() || c.cap == 5),
        denied()
    );
    Ok(())
}
