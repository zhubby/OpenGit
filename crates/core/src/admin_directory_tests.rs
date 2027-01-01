// [INPUT]: 临时 SQLite 实例、管理员、普通所有者、受限凭据与待确认的组织和项目
// [OUTPUT]: 组织和项目管理权限、过期确认、归属保护、删除与审计回归
// [POS]: 使用真实迁移和领域写入，核对管理权限与成员权限相互独立
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{identity, org, projects, store::*};
use tonic::Code;

fn fixture(root: &Path) -> R<Connection> {
    fs::create_dir(root.join("pending"))?;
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
fn directory_writes_require_a_complete_instance_administrator() -> R<()> {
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
