// [INPUT]: 隔离的 OpenGit 实例、真实 Git 文件提交、账号与路径权限
// [OUTPUT]: 仓库列表分页、Fork 上游权限、星标去重、时间、语言缓存和旧数据兼容回归
// [POS]: 通过仓库查询入口验证只读摘要及跨账号隔离
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use crate::{activity, code, collaboration, repos};

fn account<'a>(app: &'a App, db: &'a Connection, user: &str) -> R<Ctx<'a>> {
    Ok(Ctx {
        user: user.to_owned(),
        cap: 5,
        app: Some(app),
        ..auth(db, &app.root, "")?
    })
}

fn create(c: &Ctx, name: &str, public: bool, readme: bool) -> R<Repository> {
    repos::create_repository(
        c,
        NewRepo {
            name: name.into(),
            public,
            readme,
            ..Default::default()
        },
    )
}

fn get(c: &Ctx, repo: &Repository) -> R<Repository> {
    repos::get_repository(
        c,
        Repo {
            repo: repo.id.clone(),
        },
    )
}

fn star(c: &Ctx, repo: &Repository, star: bool) -> R<()> {
    activity::set_preference(
        c,
        Preference {
            repo: repo.id.clone(),
            star,
            watch: true,
            mute: false,
        },
    )?;
    Ok(())
}

#[test]
fn old_repository_bodies_stars_and_visible_pages() -> R<()> {
    let root = tempfile::tempdir()?;
    let app = App::open(root.path())?;
    let db = connect(&app.root)?;
    db.execute_batch("INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user')")?;
    let alice = account(&app, &db, "alice")?;
    let bob = account(&app, &db, "bob")?;
    let anonymous = auth(&db, &app.root, "")?;
    let first = create(&alice, "first", true, false)?;
    let hidden = create(&alice, "hidden", false, false)?;
    let last = create(&alice, "last", true, true)?;
    let mut old = serde_json::to_value(&first)?;
    for key in ["stars", "updated", "language", "upstream_id"] {
        old.as_object_mut().unwrap().remove(key);
    }
    db.execute(
        "UPDATE repos SET body=? WHERE id=?",
        params![encode(&old)?, first.id],
    )?;
    let empty = get(&bob, &first)?;
    assert!(empty.upstream_id.is_empty());
    assert_eq!(empty.stars, 0);
    assert_eq!(empty.language, UNKNOWN);
    assert!(empty.updated > 0);
    assert!(get(&bob, &hidden).is_err());
    assert!(get(&anonymous, &first).is_ok());
    assert!(get(&anonymous, &hidden).is_err());
    star(&alice, &first, true)?;
    star(&alice, &first, true)?;
    star(&bob, &first, true)?;
    star(&alice, &hidden, true)?;
    star(&bob, &last, false)?;
    let page = |after| -> R<Vec<Repository>> {
        Ok(repos::list_repositories(
            &bob,
            Page {
                after,
                limit: 1,
                ..Default::default()
            },
        )?
        .repositories)
    };
    let one = get(&bob, &first)?;
    assert_eq!(one.stars, 2);
    assert_eq!(one.updated, empty.updated);
    assert_eq!(page(0)?, std::slice::from_ref(&one));
    let two = get(&bob, &last)?;
    assert_eq!(two.stars, 0);
    assert_eq!(two.language, "Markdown");
    assert_eq!(page(one.cursor)?, std::slice::from_ref(&two));
    assert!(page(two.cursor)?.is_empty());
    assert_eq!(
        repos::list_repositories(&bob, Page::default())?.repositories,
        [one, two]
    );
    star(&alice, &first, false)?;
    assert_eq!(get(&bob, &first)?.stars, 1);
    Ok(())
}

#[test]
fn fork_upstream_is_read_only_and_bound_to_repository_visibility() -> R<()> {
    let root = tempfile::tempdir()?;
    let app = App::open(root.path())?;
    let db = connect(&app.root)?;
    db.execute_batch("INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user')")?;
    let alice = account(&app, &db, "alice")?;
    let bob = account(&app, &db, "bob")?;
    let parent = create(&alice, "private", false, true)?;
    let grant = |role| {
        repos::set_collaborator(
            &alice,
            Grant {
                repo: parent.id.clone(),
                login: "bob".into(),
                role,
                ..Default::default()
            },
        )
    };
    grant(1)?;
    let fork = collaboration::fork_repository(
        &bob,
        ForkSpec {
            repo: parent.id.clone(),
            name: "fork".into(),
            ..Default::default()
        },
    )?;
    let list_forks = |c: &Ctx| -> R<Vec<Repository>> {
        Ok(repos::list_repositories(
            c,
            Page {
                query: "bob/fork".into(),
                ..Default::default()
            },
        )?
        .repositories)
    };
    let visible = get(&bob, &fork)?;
    assert_eq!(visible.upstream_id, parent.id);
    assert_eq!(list_forks(&bob)?, [visible]);
    assert!(bob.lookup(&fork.id)?.upstream_id.is_empty());
    assert!(get(&alice, &fork).is_err());

    let scoped = Ctx {
        scope: fork.id.clone(),
        ..account(&app, &db, "bob")?
    };
    assert!(get(&scoped, &parent).is_err());
    let local = get(&scoped, &fork)?;
    assert!(local.upstream_id.is_empty());
    assert_eq!(list_forks(&scoped)?, [local]);

    grant(0)?;
    assert!(get(&bob, &fork).is_err());
    assert!(list_forks(&bob)?.is_empty());
    assert!(list_forks(&scoped)?.is_empty());
    Ok(())
}

#[test]
fn pushes_and_default_branch_changes_refresh_language_with_access_checks() -> R<()> {
    let root = tempfile::tempdir()?;
    let app = App::open(root.path())?;
    let db = connect(&app.root)?;
    db.execute_batch("INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user')")?;
    let alice = account(&app, &db, "alice")?;
    let mut bob = account(&app, &db, "bob")?;
    let repo = create(&alice, "project", true, true)?;
    db.execute(
        "UPDATE events SET created=42 WHERE repo=? AND action='repository.created'",
        [&repo.id],
    )?;
    let original = get(&alice, &repo)?;
    assert_eq!(original.language, "Markdown");
    assert_eq!(original.updated, 42);
    let commit = |branch: &str, expected: &str, paths: &[&str]| -> R<()> {
        code::commit_files(
            &alice,
            FileBatch {
                files: paths
                    .iter()
                    .map(|path| FileChange {
                        repo: repo.id.clone(),
                        branch: branch.into(),
                        expected: expected.into(),
                        path: (*path).into(),
                        content: b"test".to_vec(),
                        message: "add".into(),
                        ..Default::default()
                    })
                    .collect(),
            },
        )?;
        // 和事务执行器相同，写入成功后清理本次调用的日志。
        fs::remove_file(alice.root.join("pending").join(&repo.id))?;
        Ok(())
    };
    let head = git::exact(&git::path(&alice, &repo), "refs/heads/main")?;
    commit(
        "main",
        &head,
        &["src/lib.rs", "vendor/x.js", "vendor/y.js", "docs/test.md"],
    )?;
    let pushed = get(&alice, &repo)?;
    assert!(pushed.updated > 42);
    assert_eq!(pushed.language, "Rust");
    assert_eq!(get(&bob, &repo)?.language, "Rust");
    assert_eq!(app.languages.entries.lock().unwrap().order.len(), 2);
    commit("next", "", &["ui/main.TSX"])?;
    db.execute(
        "UPDATE events SET created=99 WHERE repo=? AND action='push'",
        [&repo.id],
    )?;
    assert_eq!(get(&alice, &repo)?.language, "Rust");
    repos::update_repository(
        &alice,
        RepoPatch {
            repo: repo.id.clone(),
            version: repo.version,
            branch: Some("next".into()),
            ..Default::default()
        },
    )?;
    let updated = get(&alice, &repo)?;
    assert_eq!(updated.language, "TypeScript");
    assert_eq!(updated.updated, 99);
    bob.permissions = vec!["issues:read".into()];
    assert_eq!(get(&bob, &repo)?.language, UNKNOWN);
    bob.permissions.clear();
    path_rules::set_path_rule(
        &alice,
        PathRule {
            repo: repo.id.clone(),
            subject: "bob".into(),
            pattern: "ui".into(),
            action: "read".into(),
            effect: "deny".into(),
            ..Default::default()
        },
    )?;
    assert_eq!(get(&bob, &repo)?.language, UNKNOWN);
    assert_eq!(
        repos::list_repositories(&bob, Page::default())?.repositories[0].language,
        UNKNOWN
    );
    assert_eq!(get(&alice, &repo)?.language, "TypeScript");
    Ok(())
}

#[test]
fn lfs_usage_is_only_visible_to_maintainers() -> R<()> {
    let root = tempfile::tempdir()?;
    let app = App::open(root.path())?;
    let db = connect(&app.root)?;
    db.execute_batch("INSERT INTO principals(name,kind) VALUES('alice','user'),('bob','user')")?;
    let alice = account(&app, &db, "alice")?;
    let bob = account(&app, &db, "bob")?;
    let repo = create(&alice, "assets", true, false)?;
    db.execute(
        "INSERT INTO lfs_objects(repo,oid,size) VALUES(?,?,?),(?,?,?)",
        params![
            repo.id,
            "a".repeat(64),
            7_i64,
            repo.id,
            "b".repeat(64),
            11_i64,
        ],
    )?;

    let reader = get(&bob, &repo)?;
    assert_eq!(reader.lfs_objects, 0);
    assert_eq!(reader.lfs_bytes, 0);

    repos::set_collaborator(
        &alice,
        Grant {
            repo: repo.id.clone(),
            login: "bob".into(),
            role: 4,
            ..Default::default()
        },
    )?;
    let maintainer = get(&bob, &repo)?;
    assert_eq!(maintainer.lfs_objects, 2);
    assert_eq!(maintainer.lfs_bytes, 18);
    Ok(())
}
