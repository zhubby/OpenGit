// [INPUT]: 临时 SQLite 实例、管理员、普通所有者、受限凭据、账号邮箱与待确认的组织、仓库和项目
// [OUTPUT]: 管理员邮箱可见性、仓库筛选和生命周期、组织与项目管理权限、过期确认、归属保护和审计回归
// [POS]: 使用真实迁移和领域写入，核对管理权限与成员权限相互独立
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    account_email, admin_repositories::*, admin_users::admin_list_users, identity, org, projects,
    repos, store::*,
};
use tonic::Code;

fn fixture(root: &Path) -> R<Connection> {
    for dir in ["pending", "repos", "tmp"] {
        fs::create_dir(root.join(dir))?;
    }
    let mut db = Connection::local(root)?;
    crate::migrations::prepare(root, &mut db, Some(id()))?;
    db.execute_batch(
        "INSERT INTO principals(name,kind,admin,disabled) VALUES
          ('alice','user',TRUE,FALSE),('bob','user',FALSE,FALSE),
          ('disabled','user',FALSE,TRUE),('gone','deleted',FALSE,TRUE);",
    )?;
    Ok(db)
}

fn caller<'a>(db: &'a Connection, root: &'a Path, user: &str) -> R<Ctx<'a>> {
    Ok(Ctx {
        user: user.into(),
        admin: user == "alice",
        cap: 5,
        ..auth(db, root, "")?
    })
}

fn team(bob: &Ctx) -> R<Org> {
    identity::create_organization(
        bob,
        Org {
            name: "team".into(),
            description: "original".into(),
            ..Default::default()
        },
    )
}

fn board(owner: &str) -> NewProject {
    NewProject {
        owner: owner.into(),
        name: "plan".into(),
        ..Default::default()
    }
}

fn deletion(p: &Project) -> AdminProjectDelete {
    AdminProjectDelete {
        project: p.id.clone(),
        version: p.version,
        confirm_name: format!("{}/{}", p.owner, p.name),
    }
}

fn expect_code<T>(result: R<T>, code: Code) {
    let err = status(result.err().expect("expected rejection"));
    assert_eq!(err.code(), code, "{err}");
}

#[test]
fn directory_operations_require_a_complete_instance_administrator() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = || caller(&db, root.path(), "alice");
    for c in [
        caller(&db, root.path(), "bob")?,
        Ctx {
            service: true,
            ..admin()?
        },
        Ctx {
            scope: "repo".into(),
            ..admin()?
        },
        Ctx {
            permissions: vec!["members:write".into()],
            ..admin()?
        },
        Ctx { cap: 4, ..admin()? },
    ] {
        expect_code(
            admin_list_users(&c, Page::default()),
            Code::PermissionDenied,
        );
        expect_code(
            admin_list_repositories(&c, AdminRepositoryQuery::default()),
            Code::PermissionDenied,
        );
        expect_code(
            admin_create_repository(&c, NewRepo::default()),
            Code::PermissionDenied,
        );
        expect_code(
            admin_update_repository(&c, AdminRepositoryPatch::default()),
            Code::PermissionDenied,
        );
        expect_code(
            admin_set_repository_deleted(&c, AdminRepositoryDeletion::default()),
            Code::PermissionDenied,
        );
        expect_code(
            org::admin_update_organization(&c, AdminOrgUpdate::default()),
            Code::PermissionDenied,
        );
        expect_code(
            org::admin_delete_organization(&c, Org::default()),
            Code::PermissionDenied,
        );
        expect_code(
            projects::admin_create_project(&c, board("bob")),
            Code::PermissionDenied,
        );
        expect_code(
            projects::admin_update_project(&c, ProjectPatch::default()),
            Code::PermissionDenied,
        );
        expect_code(
            projects::admin_delete_project(&c, AdminProjectDelete::default()),
            Code::PermissionDenied,
        );
    }
    Ok(())
}

#[test]
fn only_admin_directory_includes_account_email_and_excludes_notification_email() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = caller(&db, root.path(), "alice")?;
    let bob = caller(&db, root.path(), "bob")?;
    account_email::create(&db, "bob", "Bob@Example.org")?;
    account_email::assign_placeholder(&db, "disabled")?;
    db.execute_batch(
        "INSERT INTO email_preferences(login,email,enabled,verified)
            VALUES ('bob','notifications@example.org',TRUE,TRUE);",
    )?;
    let rows = admin_list_users(&admin, Page::default())?.users;
    assert_eq!(
        rows.iter().map(|u| u.login.as_str()).collect::<Vec<_>>(),
        ["alice", "bob", "disabled"]
    );
    assert!(rows[0].admin && rows[0].email.is_empty());
    assert_eq!(rows[1].email, "bob@example.org");
    assert!(rows[2].disabled && rows[2].email.ends_with("@users.invalid"));
    let page = Page {
        after: 1,
        limit: 1,
        ..Default::default()
    };
    assert_eq!(admin_list_users(&admin, page)?.users, rows[1..2]);
    let query = Page {
        query: "BOB".into(),
        ..Default::default()
    };
    account_email::update_account_email(
        &bob,
        AccountEmail {
            email: "updated@example.org".into(),
            placeholder: false,
        },
    )?;
    let changed = admin_list_users(&admin, query)?.users;
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].email, "updated@example.org");
    for viewer in [&admin, &bob] {
        let public = identity::list_users(viewer, Page::default())?;
        assert!(
            public
                .users
                .iter()
                .all(|user| serde_json::json!(user).get("email").is_none())
        );
        assert!(!encode(&public)?.contains("@example.org"));
        let profile = identity::profile(
            viewer,
            User {
                login: "bob".into(),
                ..Default::default()
            },
        )?;
        assert!(serde_json::json!(profile).get("email").is_none());
    }
    Ok(())
}

fn repository(owner: &str, name: &str) -> NewRepo {
    NewRepo {
        owner: owner.into(),
        name: name.into(),
        ..Default::default()
    }
}

fn archive(repo: &AdminRepository, archived: bool) -> AdminRepositoryPatch {
    AdminRepositoryPatch {
        repo: repo.id.clone(),
        version: repo.version,
        archived: Some(archived),
        ..Default::default()
    }
}

fn trash(repo: &AdminRepository, deleted: bool) -> AdminRepositoryDeletion {
    AdminRepositoryDeletion {
        repo: repo.id.clone(),
        version: repo.version,
        confirm_name: format!("{}/{}", repo.owner, repo.name),
        deleted: Some(deleted),
    }
}

#[test]
fn repository_directory_filters_before_pagination_and_rechecks_code_visibility() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = caller(&db, root.path(), "alice")?;
    let bob = caller(&db, root.path(), "bob")?;
    team(&bob)?;
    for owner in ["missing", "disabled", "gone"] {
        expect_code(
            admin_create_repository(&admin, repository(owner, "demo")),
            Code::NotFound,
        );
    }
    expect_code(
        repos::create_repository(&admin, repository("team", "demo")),
        Code::PermissionDenied,
    );
    let private = repos::create_repository(&bob, repository("team", "demo-one"))?;
    assert_eq!(private.role, 5);
    admin_create_repository(&admin, repository("bob", "demo-two"))?;
    let archived = admin_create_repository(&admin, repository("team", "other"))?;
    let archived = admin_update_repository(&admin, archive(&archived, true))?;
    let public = admin_create_repository(
        &admin,
        NewRepo {
            public: true,
            ..repository("team", "demo-three")
        },
    )?;
    let query = AdminRepositoryQuery {
        owner: "TEAM".into(),
        query: "DEMO".into(),
        limit: 1,
        ..Default::default()
    };
    let first = admin_list_repositories(&admin, query.clone())?;
    assert_eq!(first.repositories.len(), 1);
    assert_eq!(first.repositories[0].id, private.id);
    assert!(!first.repositories[0].can_read);
    assert_eq!(first.next_after, private.cursor);
    let second = admin_list_repositories(
        &admin,
        AdminRepositoryQuery {
            after: first.next_after,
            ..query
        },
    )?;
    assert_eq!(second.next_after, 0);
    assert!(public.can_read);
    assert_eq!(second.repositories, [public]);
    let by_state = |state: &str| {
        admin_list_repositories(
            &admin,
            AdminRepositoryQuery {
                owner: "team".into(),
                state: state.into(),
                ..Default::default()
            },
        )
    };
    assert_eq!(by_state("")?.repositories.len(), 3);
    assert_eq!(by_state("active")?.repositories.len(), 2);
    assert_eq!(by_state("archived")?.repositories, [archived]);
    assert!(by_state("deleted")?.repositories.is_empty());
    expect_code(by_state("all"), Code::InvalidArgument);
    expect_code(admin.repo(&private.id, 1), Code::NotFound);
    assert_eq!(bob.repo(&private.id, 1)?.role, 5);
    Ok(())
}

#[test]
fn repository_lifecycle_checks_version_name_and_state_without_granting_access() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = caller(&db, root.path(), "alice")?;
    let bob = caller(&db, root.path(), "bob")?;
    let original = admin_create_repository(&admin, repository("bob", "demo"))?;
    assert!(!original.can_read);
    expect_code(admin.repo(&original.id, 1), Code::NotFound);
    assert_eq!(bob.repo(&original.id, 1)?.role, 5);
    let patch = AdminRepositoryPatch {
        repo: original.id.clone(),
        version: original.version,
        name: Some("renamed".into()),
        description: Some("new description".into()),
        public: Some(true),
        archived: None,
    };
    expect_code(
        admin_update_repository(
            &admin,
            AdminRepositoryPatch {
                repo: "bob/demo".into(),
                ..patch.clone()
            },
        ),
        Code::InvalidArgument,
    );
    expect_code(
        admin_update_repository(
            &admin,
            AdminRepositoryPatch {
                archived: Some(true),
                ..patch.clone()
            },
        ),
        Code::InvalidArgument,
    );
    let changed = admin_update_repository(&admin, patch.clone())?;
    assert_eq!(changed.name, "renamed");
    assert_eq!(changed.description, "new description");
    assert!(changed.public && changed.can_read);
    assert_eq!(admin.repo("bob/renamed", 1)?.role, 1);
    expect_code(
        admin_update_repository(&admin, patch.clone()),
        Code::Aborted,
    );
    expect_code(
        admin_set_repository_deleted(&admin, trash(&original, true)),
        Code::Aborted,
    );
    let archived = admin_update_repository(&admin, archive(&changed, true))?;
    assert!(archived.archived);
    expect_code(
        admin_update_repository(
            &admin,
            AdminRepositoryPatch {
                version: archived.version,
                ..patch
            },
        ),
        Code::FailedPrecondition,
    );
    expect_code(bob.repo(&original.id, 5), Code::FailedPrecondition);
    let opened = admin_update_repository(&admin, archive(&archived, false))?;
    assert!(!opened.archived);
    expect_code(
        admin_set_repository_deleted(
            &admin,
            AdminRepositoryDeletion {
                confirm_name: "bob/demo".into(),
                ..trash(&opened, true)
            },
        ),
        Code::InvalidArgument,
    );
    expect_code(
        admin_set_repository_deleted(&admin, trash(&opened, false)),
        Code::Aborted,
    );
    let deleted = admin_set_repository_deleted(&admin, trash(&opened, true))?;
    assert!(deleted.deleted > 0 && !deleted.can_read);
    expect_code(bob.repo(&original.id, 1), Code::NotFound);
    expect_code(
        admin_update_repository(&admin, archive(&deleted, true)),
        Code::NotFound,
    );
    assert!(
        admin_list_repositories(&admin, AdminRepositoryQuery::default())?
            .repositories
            .is_empty()
    );
    let bin = admin_list_repositories(
        &admin,
        AdminRepositoryQuery {
            state: "deleted".into(),
            ..Default::default()
        },
    )?;
    assert_eq!(bin.repositories, std::slice::from_ref(&deleted));
    expect_code(
        admin_set_repository_deleted(
            &admin,
            AdminRepositoryDeletion {
                confirm_name: "renamed".into(),
                ..trash(&deleted, false)
            },
        ),
        Code::InvalidArgument,
    );
    let restored = admin_set_repository_deleted(&admin, trash(&deleted, false))?;
    assert!(restored.can_read && restored.deleted == 0);
    assert_eq!(bob.repo("bob/renamed", 1)?.id, original.id);
    assert_eq!(admin.repo(&original.id, 1)?.role, 1);
    let actions: Vec<String> = list(
        &db,
        "SELECT action FROM events WHERE actor='alice' AND repo=? ORDER BY id",
        [&original.id],
        |r| r.get(0),
    )?;
    assert_eq!(
        actions,
        [
            "repository.created",
            "repository.updated",
            "repository.updated",
            "repository.updated",
            "repository.deleted",
            "repository.restored"
        ]
    );
    Ok(())
}

#[test]
fn repository_restore_does_not_reactivate_deploy_keys_or_webhooks() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = caller(&db, root.path(), "alice")?;
    let original = admin_create_repository(&admin, repository("bob", "demo"))?;
    db.execute_batch(
        "INSERT INTO ssh_keys VALUES('deploy','bob','fingerprint','deploy','',0),
                                    ('personal','bob','personal','personal','',0);",
    )?;
    db.execute(
        "INSERT INTO ssh_policy VALUES('deploy',?,1,0,0)",
        [&original.id],
    )?;
    db.execute(
        "INSERT INTO webhooks VALUES('hook',?,'https://example.test/','','[]',TRUE,1)",
        [&original.id],
    )?;
    let deleted = admin_set_repository_deleted(&admin, trash(&original, true))?;
    admin_set_repository_deleted(&admin, trash(&deleted, false))?;
    let keys: Vec<String> = list(&db, "SELECT id FROM ssh_keys", [], |r| r.get(0))?;
    assert_eq!(keys, ["personal"]);
    let hooks: i64 = db.query_row(
        "SELECT count(*) FROM webhooks WHERE repo=?",
        [&original.id],
        |r| r.get(0),
    )?;
    assert_eq!(hooks, 0);
    Ok(())
}

#[test]
fn organization_change_preserves_owner_and_requires_a_fresh_confirmation() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = caller(&db, root.path(), "alice")?;
    let bob = caller(&db, root.path(), "bob")?;
    let original = team(&bob)?;
    let before = projects::admin_create_project(&admin, board("team"))?;
    expect_code(
        org::delete_organization(&admin, original.clone()),
        Code::PermissionDenied,
    );
    let renamed = org::admin_update_organization(
        &admin,
        AdminOrgUpdate {
            expected: Some(original.clone()),
            name: Some("New-Team".into()),
            description: Some("new profile".into()),
        },
    )?;
    assert_eq!(renamed.name, "new-team");
    assert_eq!(renamed.description, "new profile");
    assert_eq!(renamed.avatar_seed, original.avatar_seed);
    let detail = identity::admin_get_organization(&admin, renamed.clone())?;
    assert_eq!(detail.owner, "bob");
    assert_eq!((detail.members, detail.projects), (1, 1));
    assert!(!identity::owns(&admin, &renamed.name)?);
    let after = projects::open_board(&bob, &before.id)?;
    assert_eq!(after.owner, renamed.name);
    assert_eq!(after.version, before.version + 1);
    expect_code(
        projects::admin_delete_project(&admin, deletion(&before)),
        Code::Aborted,
    );
    expect_code(
        org::admin_delete_organization(&admin, renamed.clone()),
        Code::FailedPrecondition,
    );
    projects::admin_delete_project(&admin, deletion(&after))?;
    let changed = org::update_organization(
        &bob,
        OrgUpdate {
            org: renamed.name.clone(),
            description: "changed by owner".into(),
            ..Default::default()
        },
    )?;
    expect_code(
        org::admin_update_organization(
            &admin,
            AdminOrgUpdate {
                expected: Some(renamed.clone()),
                description: Some("conflicting change".into()),
                ..Default::default()
            },
        ),
        Code::Aborted,
    );
    expect_code(
        org::admin_delete_organization(&admin, renamed),
        Code::Aborted,
    );
    org::admin_delete_organization(&admin, changed.clone())?;
    expect_code(
        identity::admin_get_organization(&admin, changed),
        Code::NotFound,
    );
    let actions: Vec<String> = list(
        &db,
        "SELECT action FROM events WHERE actor='alice' ORDER BY id",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(
        actions,
        [
            "project.created",
            "org.renamed",
            "org.updated",
            "project.deleted",
            "org.deleted"
        ]
    );
    Ok(())
}

#[test]
fn a_failed_profile_write_rolls_back_the_rename_and_its_audit_event() -> R<()> {
    let root = tempfile::tempdir()?;
    let mut db = fixture(root.path())?;
    let original = team(&caller(&db, root.path(), "bob")?)?;
    let project = projects::create_project(&caller(&db, root.path(), "bob")?, board("team"))?;
    {
        let tx = db.transaction()?;
        tx.execute_batch(
            "CREATE TRIGGER fail_update BEFORE UPDATE OF display ON principals
             BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;",
        )?;
        let admin = caller(&tx, root.path(), "alice")?;
        let failure = org::admin_update_organization(
            &admin,
            AdminOrgUpdate {
                expected: Some(original.clone()),
                name: Some("replacement".into()),
                description: Some("updated".into()),
            },
        )
        .unwrap_err();
        assert!(failure.to_string().contains("simulated write failure"));
    }
    let bob = caller(&db, root.path(), "bob")?;
    assert_eq!(
        identity::list_organizations(&bob, Empty {})?.organizations,
        [original]
    );
    assert_eq!(projects::open_board(&bob, &project.id)?, project);
    let events: i64 = db.query_row("SELECT count(*) FROM events WHERE actor='alice'", [], |r| {
        r.get(0)
    })?;
    assert_eq!(events, 0);
    Ok(())
}

#[test]
fn organization_delete_checks_repositories_and_transfers_in_the_transaction() -> R<()> {
    let root = tempfile::tempdir()?;
    let mut db = fixture(root.path())?;
    let target = team(&caller(&db, root.path(), "bob")?)?;
    for (owner, transfer) in [("team", ""), ("bob", "team")] {
        let tx = db.transaction()?;
        let admin = caller(&tx, root.path(), "alice")?;
        let repo = Repository {
            transfer_to: transfer.into(),
            ..Default::default()
        };
        tx.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES('r',?,'repo',?)",
            params![owner, encode(&repo)?],
        )?;
        expect_code(
            org::admin_delete_organization(&admin, target.clone()),
            Code::FailedPrecondition,
        );
    }
    let admin = caller(&db, root.path(), "alice")?;
    assert_eq!(
        identity::admin_get_organization(&admin, target.clone())?.owner,
        "bob"
    );
    org::admin_delete_organization(&admin, target.clone())?;
    let replacement = team(&caller(&db, root.path(), "bob")?)?;
    assert_ne!(replacement.avatar_seed, target.avatar_seed);
    expect_code(
        org::admin_delete_organization(&admin, target),
        Code::Aborted,
    );
    Ok(())
}

#[test]
fn project_lifecycle_rechecks_id_version_and_name_without_granting_board_access() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let admin = caller(&db, root.path(), "alice")?;
    let bob = caller(&db, root.path(), "bob")?;
    for owner in ["missing", "disabled", "gone"] {
        expect_code(
            projects::admin_create_project(&admin, board(owner)),
            Code::NotFound,
        );
    }
    expect_code(
        projects::create_project(&admin, board("bob")),
        Code::PermissionDenied,
    );
    let p = projects::admin_create_project(&admin, board("bob"))?;
    expect_code(projects::open_board(&admin, &p.id), Code::NotFound);
    expect_code(projects::project(&admin, &p.id), Code::NotFound);
    assert_eq!(projects::open_board(&bob, &p.id)?, p);
    let patch = ProjectPatch {
        project: p.id.clone(),
        version: p.version,
        name: Some("roadmap".into()),
        description: Some("release".into()),
        closed: Some(true),
    };
    expect_code(
        projects::admin_update_project(
            &admin,
            ProjectPatch {
                project: "bob/plan".into(),
                ..patch.clone()
            },
        ),
        Code::InvalidArgument,
    );
    let closed = projects::admin_update_project(&admin, patch.clone())?;
    assert!(closed.closed);
    assert_eq!(closed.name, "roadmap");
    assert_eq!(closed.description, "release");
    expect_code(projects::open_board(&bob, &p.id), Code::FailedPrecondition);
    expect_code(projects::admin_update_project(&admin, patch), Code::Aborted);
    expect_code(
        projects::admin_delete_project(&admin, deletion(&p)),
        Code::Aborted,
    );
    let reopened = projects::admin_update_project(
        &admin,
        ProjectPatch {
            project: p.id.clone(),
            version: closed.version,
            closed: Some(false),
            ..Default::default()
        },
    )?;
    assert_eq!(projects::open_board(&bob, &p.id)?, reopened);
    for invalid in [
        AdminProjectDelete {
            project: "bob/roadmap".into(),
            ..deletion(&reopened)
        },
        AdminProjectDelete {
            version: 0,
            ..deletion(&reopened)
        },
        AdminProjectDelete {
            confirm_name: "roadmap".into(),
            ..deletion(&reopened)
        },
    ] {
        expect_code(
            projects::admin_delete_project(&admin, invalid),
            Code::InvalidArgument,
        );
    }
    projects::admin_delete_project(&admin, deletion(&reopened))?;
    expect_code(projects::project(&bob, &p.id), Code::NotFound);
    let columns: i64 = db.query_row(
        "SELECT count(*) FROM project_columns WHERE project=?",
        [&p.id],
        |r| r.get(0),
    )?;
    assert_eq!(columns, 0);
    Ok(())
}
