// [INPUT]: 组织名称、成员关系、仓库所有权、历史 Git 路径与管理员确认的原组织资料
// [OUTPUT]: 组织通知设置读写、所有者或实例管理员修改组织资料、组织改名与仓库归属、组织删除及关联权限的事务性变更
// [POS]: 改名保留旧 Git 地址，删除拒绝仍有仓库、项目或未决转移的组织
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::{
    identity::{admin_get_organization, organization_scope, owns},
    store::*,
};

// 在同一写事务内确认管理员看到的名称、简介及图标仍与当前组织相符。
fn confirmed_organization(c: &Ctx, expected: Option<Org>) -> R<Org> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    let expected = expected.ok_or_else(|| bad("missing organization snapshot"))?;
    let current = admin_get_organization(c, expected.clone())?;
    ensure!(current.organization.as_ref() == Some(&expected), stale());
    Ok(expected)
}

pub(crate) fn admin_update_organization(c: &Ctx, x: AdminOrgUpdate) -> R<Org> {
    let mut org = confirmed_organization(c, x.expected)?;
    let target = x
        .name
        .as_deref()
        .map(name)
        .transpose()?
        .filter(|n| *n != org.name);
    let description = x.description.filter(|d| *d != org.description);
    ensure!(
        target.is_some() || description.is_some(),
        bad("empty organization patch")
    );
    if let Some(text) = &description {
        ensure!(
            text.len() <= 4096 && !text.contains('\0'),
            bad("description")
        );
    }
    if let Some(target) = target {
        org = rename(c, org.name, target)?;
    }
    if let Some(description) = description {
        return update(
            c,
            OrgUpdate {
                org: org.name,
                description,
                avatar_seed: String::new(),
            },
        );
    }
    Ok(org)
}

pub(crate) fn admin_delete_organization(c: &Ctx, expected: Org) -> R<Empty> {
    let org = confirmed_organization(c, Some(expected))?;
    remove(c, org.name)
}

pub fn update_organization(c: &Ctx, mut x: OrgUpdate) -> R<Org> {
    organization_scope(c, "members:write")?;
    x.org = name(&x.org)?;
    ensure!(owns(c, &x.org)?, denied());
    ensure!(x.org != c.user, denied());
    ensure!(x.description.len() <= 4096, bad("description"));
    update(c, x)
}

fn update(c: &Ctx, x: OrgUpdate) -> R<Org> {
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind='org'",
        [&x.org],
        |_| Ok(()),
    )?;
    let seed = if x.avatar_seed.is_empty() {
        c.db.query_row(
            "SELECT avatar_seed FROM organization_profiles WHERE name=?",
            [&x.org],
            |r| r.get::<_, String>(0),
        )?
    } else {
        ensure!(
            x.avatar_seed.len() == 32 && x.avatar_seed.bytes().all(|byte| byte.is_ascii_hexdigit()),
            bad("avatar seed")
        );
        x.avatar_seed.to_ascii_lowercase()
    };
    c.db.execute(
        "UPDATE principals SET display=? WHERE name=? AND kind='org'",
        params![x.description, x.org],
    )?;
    c.db.execute("INSERT INTO organization_profiles(name,avatar_seed) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET avatar_seed=excluded.avatar_seed", params![x.org, seed])?;
    c.event("", "org.updated", &x.org, 0)?;
    Ok(Org {
        name: x.org,
        description: x.description,
        avatar_seed: seed,
    })
}

/// Renames an organization while preserving stable repository identifiers.
pub fn rename_organization(c: &Ctx, x: OrgRename) -> R<Org> {
    organization_scope(c, "members:write")?;
    let old = name(&x.org)?;
    let target = name(&x.name)?;
    ensure!(old != target, bad("organization name unchanged"));
    ensure!(owns(c, &old)?, denied());
    rename(c, old, target)
}

fn rename(c: &Ctx, old: String, target: String) -> R<Org> {
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind='org'",
        [&old],
        |_| Ok(()),
    )?;
    ensure!(
        c.db.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM principals WHERE name=?)",
            [&target],
            |row| row.get::<_, bool>(0),
        )?,
        Status::already_exists("organization name")
    );

    // Decode once so all target paths and body updates are validated before writes.
    let owned: Vec<(String, Repository)> = list(
        c.db,
        "SELECT id,body FROM repos WHERE owner=? ORDER BY id",
        [&old],
        |row| Ok((row.get(0)?, decode(&row.get::<_, String>(1)?)?)),
    )?;
    let transfers: Vec<(String, Repository)> = list(
        c.db,
        "SELECT id,body FROM repos WHERE owner<>?",
        [&old],
        |row| {
            let id: String = row.get(0)?;
            let repo: Repository = decode(&row.get::<_, String>(1)?)?;
            Ok((id, repo))
        },
    )?
    .into_iter()
    .filter(|(_, repo)| repo.transfer_to == old)
    .collect();
    for (id, repo) in &owned {
        let path = format!("{target}/{}", repo.name);
        let existing: Option<String> =
            c.db.query_row("SELECT id FROM paths WHERE path=?", [&path], |row| {
                row.get(0)
            })
            .optional()?;
        ensure!(
            existing.as_deref().is_none_or(|value| value == id),
            Status::already_exists("repository path")
        );
    }

    // Add the replacement principal first. This keeps foreign-key checks active
    // while the dependent rows move from the old name to the new name.
    c.db.execute(
        "INSERT INTO principals(name,kind,display,admin,disabled) SELECT ?,kind,display,admin,disabled FROM principals WHERE name=?",
        params![target, old],
    )?;
    c.db.execute(
        "INSERT INTO organization_profiles(name,avatar_seed) SELECT ?,avatar_seed FROM organization_profiles WHERE name=?",
        params![target, old],
    )?;
    // Update children before removing the old principal because the baseline
    // foreign keys intentionally avoid ON UPDATE CASCADE on both databases.
    c.db.execute("UPDATE members SET org=? WHERE org=?", params![target, old])?;
    c.db.execute(
        "UPDATE projects SET owner=?,version=version+1,updated=? WHERE owner=?",
        params![target, now(), old],
    )?;
    c.db.execute(
        "UPDATE nested_teams SET org=? WHERE org=?",
        params![target, old],
    )?;
    c.db.execute(
        "UPDATE org_defaults SET org=? WHERE org=?",
        params![target, old],
    )?;
    c.db.execute(
        "UPDATE org_notification_settings SET org=? WHERE org=?",
        params![target, old],
    )?;
    for (id, mut repo) in owned {
        repo.owner = target.clone();
        if repo.transfer_to == old {
            repo.transfer_to = target.clone();
        }
        repo.version += 1;
        c.db.execute(
            "UPDATE repos SET owner=?,body=? WHERE id=?",
            params![target, encode(&repo)?, id],
        )?;
        let path = format!("{target}/{}", repo.name);
        c.db.execute(
            "INSERT INTO paths(path,id) VALUES(?,?) ON CONFLICT(path) DO NOTHING",
            params![path, repo.id],
        )?;
    }
    for (id, mut repo) in transfers {
        repo.transfer_to = target.clone();
        repo.version += 1;
        c.db.execute(
            "UPDATE repos SET body=? WHERE id=?",
            params![encode(&repo)?, id],
        )?;
    }
    c.db.execute("DELETE FROM principals WHERE name=? AND kind='org'", [&old])?;
    c.event("", "org.renamed", &format!("{old}/{target}"), 0)?;
    Ok(Org {
        name: target.clone(),
        description: c.db.query_row(
            "SELECT display FROM principals WHERE name=?",
            [&target],
            |row| row.get(0),
        )?,
        avatar_seed: c.db.query_row(
            "SELECT avatar_seed FROM organization_profiles WHERE name=?",
            [&target],
            |row| row.get(0),
        )?,
    })
}

/// Deletes an empty organization and its derived team policy records.
pub fn delete_organization(c: &Ctx, x: Org) -> R<Empty> {
    organization_scope(c, "members:write")?;
    let org = name(&x.name)?;
    ensure!(owns(c, &org)?, denied());
    remove(c, org)
}

fn remove(c: &Ctx, org: String) -> R<Empty> {
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind='org'",
        [&org],
        |_| Ok(()),
    )?;
    let repositories: i64 =
        c.db.query_row("SELECT COUNT(*) FROM repos WHERE owner=?", [&org], |row| {
            row.get(0)
        })?;
    ensure!(repositories == 0, blocked("organization has repositories"));
    let projects: bool = c.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE owner=?)",
        [&org],
        |row| row.get(0),
    )?;
    ensure!(!projects, blocked("organization has projects"));

    // A pending transfer would otherwise retain a target that no longer exists.
    let incoming: Vec<String> = list(c.db, "SELECT body FROM repos", [], |row| row.get(0))?;
    for body in incoming {
        let repo: Repository = decode(&body)?;
        ensure!(
            repo.transfer_to != org,
            blocked("organization has pending repository transfers")
        );
    }

    c.db.execute("DELETE FROM nested_teams WHERE org=?", [&org])?;
    c.db.execute("DELETE FROM org_defaults WHERE org=?", [&org])?;
    c.db.execute("DELETE FROM org_notification_settings WHERE org=?", [&org])?;
    c.db.execute("DELETE FROM members WHERE org=?", [&org])?;
    // Historical paths may still identify a repository transferred elsewhere.
    // Keep them so old Git remotes remain valid and authorization is recalculated.
    c.db.execute("DELETE FROM principals WHERE name=? AND kind='org'", [&org])?;
    c.event("", "org.deleted", &org, 0)?;
    Ok(Empty {})
}

/// Reads organization email notification settings for any member.
pub fn get_org_notification_settings(c: &Ctx, x: Org) -> R<OrgNotificationSettings> {
    organization_scope(c, "members:read")?;
    let org = name(&x.name)?;
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind='org'",
        [&org],
        |_| Ok(()),
    )?;
    c.db.query_row(
        "SELECT 1 FROM members WHERE org=? AND login=? AND team=''",
        params![org, c.user],
        |_| Ok(()),
    )?;
    let enabled =
        c.db.query_row(
            "SELECT email_enabled FROM org_notification_settings WHERE org=?",
            [&org],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(true);
    Ok(OrgNotificationSettings {
        org,
        email_enabled: enabled,
    })
}

/// Updates organization email notification settings. Only an owner may change it.
pub fn update_org_notification_settings(
    c: &Ctx,
    mut x: OrgNotificationSettings,
) -> R<OrgNotificationSettings> {
    organization_scope(c, "members:write")?;
    x.org = name(&x.org)?;
    c.db.query_row(
        "SELECT 1 FROM principals WHERE name=? AND kind='org'",
        [&x.org],
        |_| Ok(()),
    )?;
    ensure!(owns(c, &x.org)? && x.org != c.user, denied());
    c.db.execute("INSERT INTO org_notification_settings(org,email_enabled) VALUES(?,?) ON CONFLICT(org) DO UPDATE SET email_enabled=excluded.email_enabled", params![x.org, x.email_enabled])?;
    c.event("", "org.notifications", &encode(&x)?, 0)?;
    Ok(x)
}
