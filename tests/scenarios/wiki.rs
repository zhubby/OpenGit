// [INPUT]: 临时 OpenGit 实例、两个账号、仓库令牌与真实 og 进程
// [OUTPUT]: Wiki 版本冲突、检索与快照、撤权、归档、导出和备份恢复断言
// [POS]: 只访问测试创建的回环服务、数据库和目录
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;
use std::os::unix::fs::{PermissionsExt, symlink};

const GUIDE: &str = "运维/数据库";
const TEXT: &str = "# 安装\n\n连接 %_? 测试\n";

fn edit(repo: &str, path: &str, version: i64, body: &str) -> WikiEdit {
    WikiEdit {
        repo: repo.into(),
        path: path.into(),
        version,
        title: "部署指南".into(),
        body: body.into(),
    }
}

fn key(repo: &str, version: i64) -> WikiKey {
    WikiKey {
        repo: repo.into(),
        path: GUIDE.into(),
        version,
    }
}

fn history(repo: &str, before: i64) -> WikiHistoryQuery {
    WikiHistoryQuery {
        repo: repo.into(),
        path: GUIDE.into(),
        before,
        limit: 2,
    }
}

fn restore(repo: &str, version: i64, source_version: i64) -> WikiRestore {
    WikiRestore {
        repo: repo.into(),
        path: GUIDE.into(),
        version,
        source_version,
    }
}

fn search(repo: &str, query: &str) -> WikiQuery {
    WikiQuery {
        repo: repo.into(),
        query: query.into(),
        ..Default::default()
    }
}

pub(super) async fn seed(c: &mut Client, token: &str, repo: &str) {
    call!(c, token, put_wiki_page, edit(repo, GUIDE, 0, TEXT));
    call!(c, token, put_wiki_page, edit(repo, GUIDE, 1, "第二版"));
    call!(c, token, delete_wiki_page, key(repo, 2));
    call!(c, token, restore_wiki_page, restore(repo, 3, 1));
}

pub(super) async fn check(c: &mut Client, token: &str, repo: &str) {
    let page = call!(c, token, get_wiki_page, key(repo, 0));
    assert_eq!(page.version, 4);
    assert_eq!(page.source_version, 1);
    assert_eq!(page.body, TEXT);
    assert_eq!(call!(c, token, get_wiki_page, key(repo, 2)).body, "第二版");
    let recent = call!(c, token, list_wiki_history, history(repo, 0));
    assert_eq!(recent.versions[0].action, "restored");
    assert_eq!(recent.versions[1].action, "deleted");
    assert_eq!(recent.next, 3);
    let old = call!(c, token, list_wiki_history, history(repo, recent.next));
    assert_eq!(old.versions[0].action, "updated");
    assert_eq!(old.versions[1].action, "created");
    assert_eq!(old.next, 0);
    for term in ["运维/", "部署指南", "%_?"] {
        let result = call!(c, token, list_wiki_pages, search(repo, term));
        assert!(
            result
                .pages
                .iter()
                .any(|row| row.path == GUIDE && row.body.is_empty())
        );
    }
}

#[tokio::test]
async fn revisions_and_access() {
    let root = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(root.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let r = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "wiki".into(),
            ..Default::default()
        }
    );
    let repo = &r.id;
    seed(&mut c, &alice, repo).await;
    check(&mut c, &alice, "alice/wiki").await;

    let events = call!(
        c,
        &alice,
        list_events,
        EventQuery {
            repo: repo.clone(),
            ..Default::default()
        }
    );
    let actions: Vec<_> = events
        .events
        .iter()
        .filter(|e| e.detail == GUIDE)
        .map(|e| e.action.as_str())
        .collect();
    assert_eq!(
        actions,
        [
            "wiki.created",
            "wiki.updated",
            "wiki.deleted",
            "wiki.restored"
        ]
    );
    assert!(
        call!(c, &alice, list_wiki_pages, search(repo, "第二版"))
            .pages
            .is_empty()
    );

    for path in [
        "",
        "a/../b",
        "/a",
        "a//b",
        "a\\b",
        ".git/hooks",
        "a/",
        "x\0",
    ] {
        assert_eq!(
            c.put_wiki_page(req(&alice, edit(repo, path, 0, TEXT)))
                .await
                .unwrap_err()
                .code(),
            Code::InvalidArgument
        );
    }
    assert_eq!(
        c.put_wiki_page(req(&alice, edit(repo, "big", 0, &"x".repeat(262145))))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    assert_eq!(
        c.put_wiki_page(req(&alice, edit(repo, GUIDE, 3, TEXT)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        c.delete_wiki_page(req(&alice, key(repo, 2)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        c.restore_wiki_page(req(&alice, restore(repo, 3, 1)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        c.restore_wiki_page(req(&alice, restore(repo, 4, 3)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );

    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant(1));
    assert_eq!(call!(c, &bob, get_wiki_page, key(repo, 1)).body, TEXT);
    assert_eq!(
        c.delete_wiki_page(req(&bob, key(repo, 4)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    call!(c, &alice, set_collaborator, grant(3));
    let scoped = |permission: &str| TokenSpec {
        repo: repo.clone(),
        role: 3,
        scopes: vec![permission.into()],
        ..Default::default()
    };
    let read = call!(c, &bob, mint_token, scoped("code:read")).token;
    let write = call!(c, &bob, mint_token, scoped("code:write")).token;
    assert_eq!(
        c.put_wiki_page(req(&read, edit(repo, GUIDE, 4, TEXT)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.get_wiki_page(req(&write, key(repo, 0)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let deleted = call!(c, &write, delete_wiki_page, key(repo, 4));
    assert_eq!(deleted.author, "bob");
    assert!(deleted.body.is_empty());
    assert!(deleted.title.is_empty());
    assert_eq!(
        c.get_wiki_page(req(&read, key(repo, 0)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert!(
        call!(c, &read, list_wiki_pages, search(repo, ""))
            .pages
            .is_empty()
    );
    let deleted_query = WikiQuery {
        include_deleted: true,
        ..search(repo, "")
    };
    let marked = call!(c, &read, list_wiki_pages, deleted_query).pages;
    assert_eq!(marked.len(), 1);
    assert_eq!(marked[0].title, "部署指南");
    assert_eq!(marked[0].action, "deleted");
    assert_eq!(marked[0].version, deleted.version);
    assert_eq!(
        c.put_wiki_page(req(&write, edit(repo, GUIDE, 0, "new")))
            .await
            .unwrap_err()
            .code(),
        Code::AlreadyExists
    );
    let restored = call!(c, &write, restore_wiki_page, restore(repo, 5, 2));
    assert_eq!(restored.version, 6);
    assert!(restored.title.is_empty() && restored.body.is_empty());
    assert_eq!(call!(c, &read, get_wiki_page, key(repo, 0)).body, "第二版");
    call!(c, &alice, set_collaborator, grant(0));
    assert_eq!(
        c.get_wiki_page(req(&read, key(repo, 1)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_wiki_history(req(&read, history(repo, 0)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_wiki_pages(req(&bob, search(repo, "")))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.delete_wiki_page(req(&write, key(repo, 6)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );

    call!(
        c,
        &alice,
        update_repository,
        RepoPatch {
            repo: repo.clone(),
            version: r.version,
            archived: Some(true),
            ..Default::default()
        }
    );
    assert_eq!(call!(c, &alice, get_wiki_page, key(repo, 0)).body, "第二版");
    assert_eq!(
        c.put_wiki_page(req(&alice, edit(repo, GUIDE, 6, "new")))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.delete_wiki_page(req(&alice, key(repo, 6)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.restore_wiki_page(req(&alice, restore(repo, 6, 1)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
}

#[tokio::test]
async fn snapshot_paging_and_export() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let token = activate(&mut c).await;
    call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let repo = "alice/demo";
    let og = |args: &[&str], success: bool| -> Value {
        let out = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(root)
            .env_clear()
            .env("HOME", root)
            .env("OPENGIT_CONFIG_DIR", root.join("config"))
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .env("OPENGIT_TOKEN", &token)
            .args(["--json", "-R", repo, "wiki"])
            .args(args)
            .output()
            .unwrap();
        assert_eq!(
            out.status.success(),
            success,
            "{args:?} {}",
            String::from_utf8_lossy(&out.stderr)
        );
        if success {
            serde_json::from_slice(&out.stdout).unwrap()
        } else {
            assert!(out.stdout.is_empty());
            Value::Null
        }
    };
    fs::write(root.join("doc.md"), TEXT).unwrap();
    assert_eq!(
        og(&["put", GUIDE, "-t", "部署", "--file", "doc.md"], true)["version"],
        1
    );
    assert_eq!(og(&["view", GUIDE], true)["body"], TEXT);
    assert_eq!(
        og(
            &["put", GUIDE, "-t", "部署", "--version", "1", "-b", "修订"],
            true
        )["version"],
        2
    );
    assert_eq!(og(&["view", GUIDE, "--version", "1"], true)["body"], TEXT);
    og(&["delete", GUIDE, "--version", "2"], false);
    og(&["delete", GUIDE, "--version", "2", "--yes"], true);
    assert_eq!(og(&["history", GUIDE, "-L", "1"], true)["next"], 3);
    assert_eq!(
        og(&["restore", GUIDE, "--version", "3", "--from", "1"], true)["version"],
        4
    );
    assert_eq!(og(&["list", "-q", "%_?"], true)["pages"][0]["path"], GUIDE);

    for n in 0..11 {
        call!(
            c,
            &token,
            put_wiki_page,
            edit(repo, &format!("ref/{n}"), 0, &format!("text-{n}"))
        );
    }
    let mut query = WikiQuery {
        include_body: true,
        ..search(repo, "")
    };
    let first = call!(c, &token, list_wiki_pages, query.clone());
    assert_eq!(first.pages.len(), 10);
    assert!(first.next > 0);
    query.snapshot = first.snapshot;
    query.after = first.next;
    call!(
        c,
        &token,
        put_wiki_page,
        edit(repo, "ref/10", 1, "after snapshot")
    );
    call!(c, &token, put_wiki_page, edit(repo, "more", 0, "new entry"));
    let rest = call!(c, &token, list_wiki_pages, query);
    assert_eq!(rest.pages.len(), 2);
    assert_eq!(rest.pages[1].body, "text-10");
    assert_eq!(rest.next, 0);
    assert_eq!(og(&["export", "pages"], true)["pages"], 13);
    let pages = root.join("pages");
    assert_eq!(
        fs::metadata(&pages).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let manifest = fs::read_to_string(pages.join("manifest.jsonl")).unwrap();
    let mut seen = std::collections::HashSet::new();
    for line in manifest.lines() {
        let row: Value = serde_json::from_str(line).unwrap();
        let path = row["path"].as_str().unwrap();
        assert!(seen.insert(path.to_owned()));
        let entry = call!(
            c,
            &token,
            get_wiki_page,
            WikiKey {
                path: path.into(),
                repo: repo.into(),
                version: 0
            }
        );
        assert_eq!(row["version"], entry.version);
        assert_eq!(
            fs::read_to_string(pages.join(row["file"].as_str().unwrap())).unwrap(),
            entry.body
        );
    }
    assert_eq!(seen.len(), 13);
    og(&["export", "pages"], false);
    symlink(&pages, root.join("alias")).unwrap();
    og(&["export", "alias"], false);
    assert_eq!(
        fs::read_to_string(pages.join("manifest.jsonl")).unwrap(),
        manifest
    );
}
