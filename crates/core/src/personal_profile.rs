// [INPUT]: 当前身份、账号资料、可见仓库和置顶偏好。
// [OUTPUT]: 公开资料、置顶仓库和布局的只读默认值、可见性过滤和版本化更新。
// [POS]: P2-0/P2-1 个人资料 RPC，服务端负责资料和仓库可见性。
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::{repos, store::*};

const DEFAULT_LAYOUT: &[&str] = &[
    "welcome",
    "pending",
    "recent-repositories",
    "my-work",
    "open-merge-requests",
    "activity",
    "stats",
];

fn ensure_profile(c: &Ctx, login: &str) -> R<()> {
    c.db.execute(
        "INSERT INTO user_profiles(login) VALUES(?) ON CONFLICT(login) DO NOTHING",
        [&login],
    )?;
    Ok(())
}

fn valid_website(value: &str) -> bool {
    if value.is_empty() {
        return true;
    }
    let Some(rest) = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))
    else {
        return false;
    };
    !rest.is_empty() && !rest.contains([' ', '\n', '\r', '\t']) && !rest.contains(['#', '?'])
}

fn profile_row(c: &Ctx, login: &str) -> R<PublicProfile> {
    // Get* 在只读事务中执行。缺失的偏好按表默认值投影，首次保存时才创建记录。
    let profile =
        c.db.query_row(
            "SELECT p.name,p.display,coalesce(a.seed,''),coalesce(u.bio,''),coalesce(u.status,''),
                CAST(coalesce(u.status_expires,0) AS BIGINT),coalesce(u.website,''),CAST(coalesce(u.version,1) AS BIGINT)
         FROM principals p LEFT JOIN user_avatars a ON a.login=p.name
         LEFT JOIN user_profiles u ON u.login=p.name
         WHERE p.kind='user' AND p.name=? AND NOT p.disabled",
            [&login],
            |r| {
                Ok(PublicProfile {
                    login: r.get(0)?,
                    display: r.get(1)?,
                    avatar_seed: r.get(2)?,
                    bio: r.get(3)?,
                    status: r.get(4)?,
                    status_expires: r.get(5)?,
                    website: r.get(6)?,
                    version: r.get(7)?,
                    ..Default::default()
                })
            },
        )
        .optional()?
        .ok_or_else(absent)?;
    let mut profile = profile;
    if profile.status_expires > 0 && profile.status_expires <= now() {
        profile.status.clear();
        profile.status_expires = 0;
    }
    profile.organizations = c.db.rows(
        "SELECT m.org FROM members m JOIN principals o ON o.name=m.org WHERE m.login=? AND m.team='' AND o.kind='org' AND (?=? OR EXISTS(SELECT 1 FROM members viewer WHERE viewer.org=m.org AND viewer.login=?)) ORDER BY m.org",
        params![login, c.user, login, c.user],
        |r| r.get(0),
    )?;
    let ids = c.db.rows(
        "SELECT repo FROM pinned_repositories WHERE login=? ORDER BY position",
        [&login],
        |r| r.get::<_, String>(0),
    )?;
    for id in ids {
        let repo = match repos::get_repository(c, Repo { repo: id }) {
            Ok(repo) => repo,
            Err(error)
                if error.downcast_ref::<Status>().is_some_and(|status| {
                    matches!(
                        status.code(),
                        tonic::Code::NotFound | tonic::Code::PermissionDenied
                    )
                }) =>
            {
                continue;
            }
            Err(error) => return Err(error),
        };
        profile.pinned.push(ProfileRepository {
            id: repo.id,
            owner: repo.owner,
            name: repo.name,
            description: repo.description,
            branch: repo.branch,
            internal: repo.internal,
            language: repo.language,
            updated: repo.updated.to_string(),
        });
    }
    Ok(profile)
}

pub fn get_public_profile(c: &Ctx, input: ProfileQuery) -> R<PublicProfile> {
    c.unrestricted()?;
    let login = name(if input.login.is_empty() {
        &c.user
    } else {
        &input.login
    })?;
    profile_row(c, &login)
}

pub fn update_public_profile(c: &Ctx, input: ProfilePatch) -> R<PublicProfile> {
    c.unrestricted()?;
    ensure!(input.version > 0, bad("profile version"));
    ensure!(
        input.bio.as_deref().unwrap_or("").chars().count() <= 512,
        bad("bio too long")
    );
    ensure!(
        input.status.as_deref().unwrap_or("").chars().count() <= 160,
        bad("status too long")
    );
    ensure!(
        valid_website(input.website.as_deref().unwrap_or("")),
        bad("website must use http or https")
    );
    ensure_profile(c, &c.user)?;
    let current: i64 = c.db.query_row(
        "SELECT CAST(version AS BIGINT) FROM user_profiles WHERE login=?",
        [&c.user],
        |r| r.get(0),
    )?;
    ensure!(current == input.version, stale());
    if let Some(value) = input.display {
        ensure!(
            value.chars().count() <= 120 && !value.trim().is_empty(),
            bad("display name")
        );
        c.db.execute(
            "UPDATE principals SET display=? WHERE name=? AND kind='user' AND NOT disabled",
            params![value, c.user],
        )?;
    }
    if let Some(value) = input.bio {
        c.db.execute(
            "UPDATE user_profiles SET bio=? WHERE login=?",
            params![value, c.user],
        )?;
    }
    if let Some(value) = input.status {
        c.db.execute(
            "UPDATE user_profiles SET status=? WHERE login=?",
            params![value, c.user],
        )?;
    }
    if let Some(value) = input.status_expires {
        ensure!(value >= 0, bad("status expiry"));
        c.db.execute(
            "UPDATE user_profiles SET status_expires=? WHERE login=?",
            params![value, c.user],
        )?;
    }
    if let Some(value) = input.website {
        c.db.execute(
            "UPDATE user_profiles SET website=? WHERE login=?",
            params![value, c.user],
        )?;
    }
    c.db.execute(
        "UPDATE user_profiles SET version=version+1,updated=? WHERE login=?",
        params![now(), c.user],
    )?;
    profile_row(c, &c.user)
}

pub fn get_pinned_repositories(c: &Ctx, _: Empty) -> R<PinnedRepositories> {
    c.unrestricted()?;
    Ok(PinnedRepositories {
        repositories: c.db.rows(
            "SELECT repo FROM pinned_repositories WHERE login=? ORDER BY position",
            [&c.user],
            |r| r.get(0),
        )?,
        version: c
            .db
            .query_row(
                "SELECT CAST(version AS BIGINT) FROM user_profiles WHERE login=?",
                [&c.user],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(1),
    })
}

pub fn update_pinned_repositories(c: &Ctx, input: PinnedRepositories) -> R<PinnedRepositories> {
    c.unrestricted()?;
    ensure!(
        input.repositories.len() <= 6,
        bad("at most six pinned repositories")
    );
    ensure_profile(c, &c.user)?;
    let current: i64 = c.db.query_row(
        "SELECT CAST(version AS BIGINT) FROM user_profiles WHERE login=?",
        [&c.user],
        |r| r.get(0),
    )?;
    ensure!(current == input.version, stale());
    let mut seen = std::collections::HashSet::new();
    let mut resolved = Vec::with_capacity(input.repositories.len());
    for key in &input.repositories {
        let repo = c.repo(key, 1)?;
        ensure!(
            seen.insert(repo.id.clone()),
            bad("duplicate pinned repository")
        );
        resolved.push(repo.id);
    }
    c.db.execute("DELETE FROM pinned_repositories WHERE login=?", [&c.user])?;
    for (position, repo) in resolved.iter().enumerate() {
        c.db.execute(
            "INSERT INTO pinned_repositories(login,repo,position) VALUES(?,?,?)",
            params![c.user, repo, position as i64],
        )?;
    }
    c.db.execute(
        "UPDATE user_profiles SET version=version+1,updated=? WHERE login=?",
        params![now(), c.user],
    )?;
    get_pinned_repositories(c, Empty {})
}

fn ensure_layout(c: &Ctx) -> R<()> {
    let order = DEFAULT_LAYOUT.join(",");
    c.db.execute(
        "INSERT INTO home_layout_preferences(login,block_order) VALUES(?,?) ON CONFLICT(login) DO NOTHING",
        params![c.user, order],
    )?;
    Ok(())
}

fn layout_value(c: &Ctx) -> R<HomeLayout> {
    let (blocks, version): (String, i64) =
        c.db.query_row(
            "SELECT block_order,CAST(version AS BIGINT) FROM home_layout_preferences WHERE login=?",
            [&c.user],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_else(|| (DEFAULT_LAYOUT.join(","), 1));
    Ok(HomeLayout {
        blocks: blocks.split(',').map(str::to_owned).collect(),
        version,
    })
}

pub fn get_home_layout(c: &Ctx, _: Empty) -> R<HomeLayout> {
    c.unrestricted()?;
    layout_value(c)
}

pub fn update_home_layout(c: &Ctx, input: HomeLayout) -> R<HomeLayout> {
    c.unrestricted()?;
    ensure!(input.version > 0, bad("layout version"));
    ensure!(
        input.blocks.len() == DEFAULT_LAYOUT.len(),
        bad("layout must include every block")
    );
    let allowed = DEFAULT_LAYOUT
        .iter()
        .copied()
        .collect::<std::collections::HashSet<_>>();
    let mut seen = std::collections::HashSet::new();
    for block in &input.blocks {
        ensure!(
            allowed.contains(block.as_str()) && seen.insert(block),
            bad("invalid or duplicate layout block")
        );
    }
    ensure_layout(c)?;
    let current: i64 = c.db.query_row(
        "SELECT CAST(version AS BIGINT) FROM home_layout_preferences WHERE login=?",
        [&c.user],
        |r| r.get(0),
    )?;
    ensure!(current == input.version, stale());
    c.db.execute("UPDATE home_layout_preferences SET block_order=?,version=version+1,updated=? WHERE login=?", params![input.blocks.join(","), now(), c.user])?;
    layout_value(c)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{repos, store::Connection};

    fn context<'a>(app: &'a App, db: &'a Connection, user: &str) -> R<Ctx<'a>> {
        Ok(Ctx {
            user: user.into(),
            cap: 5,
            app: Some(app),
            ..auth(db, &app.root, "")?
        })
    }

    #[test]
    fn profile_and_pins_are_versioned_and_visibility_filtered() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute_batch(
            "INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user')",
        )?;
        let alice = context(&app, &db, "alice")?;
        let bob = context(&app, &db, "bob")?;
        let public = repos::create_repository(
            &alice,
            NewRepo {
                name: "public".into(),
                internal: true,
                ..Default::default()
            },
        )?;
        let private = repos::create_repository(
            &alice,
            NewRepo {
                name: "private".into(),
                internal: false,
                ..Default::default()
            },
        )?;
        let initial = get_public_profile(
            &bob,
            ProfileQuery {
                login: "alice".into(),
            },
        )?;
        assert_eq!(initial.version, 1);
        assert!(initial.pinned.is_empty());
        let updated = update_public_profile(
            &alice,
            ProfilePatch {
                bio: Some("hello".into()),
                website: Some("https://example.test".into()),
                version: 1,
                ..Default::default()
            },
        )?;
        assert_eq!(updated.bio, "hello");
        assert_eq!(updated.version, 2);
        assert!(
            update_public_profile(
                &alice,
                ProfilePatch {
                    version: 1,
                    ..Default::default()
                }
            )
            .is_err()
        );
        let pins = update_pinned_repositories(
            &alice,
            PinnedRepositories {
                repositories: vec![private.id.clone(), public.id.clone()],
                version: 2,
            },
        )?;
        assert_eq!(pins.repositories.len(), 2);
        let bob_profile = get_public_profile(
            &bob,
            ProfileQuery {
                login: "alice".into(),
            },
        )?;
        assert_eq!(bob_profile.pinned.len(), 1);
        assert_eq!(bob_profile.pinned[0].id, public.id);
        assert!(
            get_public_profile(
                &bob,
                ProfileQuery {
                    login: "missing".into()
                }
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn pins_reject_duplicates_and_more_than_six() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        let alice = context(&app, &db, "alice")?;
        let repo = repos::create_repository(
            &alice,
            NewRepo {
                name: "demo".into(),
                ..Default::default()
            },
        )?;
        assert!(
            update_pinned_repositories(
                &alice,
                PinnedRepositories {
                    repositories: vec![repo.id.clone(), repo.id],
                    version: 1
                }
            )
            .is_err()
        );
        assert!(
            update_pinned_repositories(
                &alice,
                PinnedRepositories {
                    repositories: vec!["a".into(); 7],
                    version: 1
                }
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn layout_is_whitelisted_and_versioned() -> R<()> {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let db = Connection::local(&app.root)?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES('alice','user')",
            [],
        )?;
        let alice = context(&app, &db, "alice")?;
        let initial = get_home_layout(&alice, Empty {})?;
        assert_eq!(initial.blocks, DEFAULT_LAYOUT);
        let mut reordered = initial.blocks.clone();
        reordered.swap(0, 1);
        let updated = update_home_layout(
            &alice,
            HomeLayout {
                blocks: reordered.clone(),
                version: initial.version,
            },
        )?;
        assert_eq!(updated.blocks, reordered);
        assert!(
            update_home_layout(
                &alice,
                HomeLayout {
                    blocks: reordered.clone(),
                    version: initial.version
                }
            )
            .is_err()
        );
        assert!(
            update_home_layout(
                &alice,
                HomeLayout {
                    blocks: vec!["unknown".into(); 7],
                    version: updated.version
                }
            )
            .is_err()
        );
        Ok(())
    }
}
