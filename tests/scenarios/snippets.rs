// [INPUT]: 回环 OpenGit 服务、双用户令牌、og 进程与临时文本文件
// [OUTPUT]: 片段范围、检索、历史、权限、归档、版本冲突及跨引擎恢复断言
// [POS]: 验证真实客户端与服务器，私有和共享片段分别回读
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;

fn file(name: &str, content: &str) -> SnippetFile {
    SnippetFile {
        name: name.into(),
        content: content.into(),
    }
}

fn sample(repo: &str) -> NewSnippet {
    NewSnippet {
        repo: repo.into(),
        title: "示例片段".into(),
        files: vec![
            file("main.rs", "fn main() {}\n"),
            file("说明.md", "跨行\n检索\"引号\""),
        ],
    }
}

fn key(s: &Snippet) -> SnippetKey {
    SnippetKey {
        repo: s.repo.clone(),
        id: s.id.clone(),
        version: s.version,
    }
}

fn patch(s: &Snippet) -> SnippetPatch {
    SnippetPatch {
        repo: s.repo.clone(),
        id: s.id.clone(),
        version: s.version,
        title: Some("新版本".into()),
        files: vec![],
    }
}

fn history(s: &Snippet, after: i64) -> SnippetHistory {
    SnippetHistory {
        repo: s.repo.clone(),
        id: s.id.clone(),
        after,
        limit: 1,
    }
}

fn query(repo: &str, term: &str) -> SnippetQuery {
    SnippetQuery {
        repo: repo.into(),
        query: term.into(),
        ..Default::default()
    }
}

pub(super) async fn seed(c: &mut Client, token: &str, repo: &str) {
    for scope in ["", repo] {
        let s = call!(c, token, create_snippet, sample(scope));
        let mut edit = patch(&s);
        edit.files = vec![file("v2.rs", "恢复后的代码片段")];
        call!(c, token, update_snippet, edit);
    }
}

pub(super) async fn check(c: &mut Client, token: &str, repo: &str) {
    for scope in ["", repo] {
        let rows = call!(c, token, list_snippets, query(scope, "恢复后的代码片段"));
        assert_eq!(rows.snippets.len(), 1);
        let current = &rows.snippets[0];
        assert_eq!(current.version, 2);
        assert_eq!(current.repo.is_empty(), scope.is_empty());
        assert_eq!(
            call!(c, token, get_snippet, key(current)).files,
            [file("v2.rs", "恢复后的代码片段")]
        );
        let old = call!(c, token, list_snippet_versions, history(current, 0));
        assert_eq!(old.snippets[0].version, 1);
        assert_eq!(
            call!(c, token, get_snippet, key(&old.snippets[0])).files,
            sample(scope).files
        );
    }
}

#[tokio::test]
async fn private_search_history_and_validation() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let one = call!(c, &bob, create_snippet, sample(""));
    let two = call!(c, &bob, create_snippet, sample(""));
    // 即使是实例管理员也不能枚举或操作他人的私有片段。
    assert!(
        call!(c, &alice, list_snippets, query("", ""))
            .snippets
            .is_empty()
    );
    assert_eq!(
        c.get_snippet(req(&alice, key(&one)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_snippet_versions(req(&alice, history(&one, 0)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.update_snippet(req(&alice, patch(&one)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.delete_snippet(req(&alice, key(&one)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert!(
        !call!(c, &alice, audit, EventQuery::default())
            .events
            .iter()
            .any(|e| e.action.starts_with("snippet."))
    );

    let mut ids = [&one.id, &two.id];
    ids.sort();
    let mut page = query("", "行\n检索\"");
    page.limit = 1;
    for expected in ids {
        let found = call!(c, &bob, list_snippets, page.clone()).snippets;
        assert_eq!(found.len(), 1);
        assert_eq!(&found[0].id, expected);
        assert!(found[0].files.is_empty());
        page.after.clone_from(expected);
    }
    assert!(call!(c, &bob, list_snippets, page).snippets.is_empty());
    for term in ["main.rs", "示例", "说明.md"] {
        assert_eq!(
            call!(c, &bob, list_snippets, query("", term))
                .snippets
                .len(),
            2
        );
    }
    for term in ["MAIN.RS", "content", "%", "_"] {
        assert!(
            call!(c, &bob, list_snippets, query("", term))
                .snippets
                .is_empty()
        );
    }

    let mut edits = patch(&one);
    edits.files = vec![file("only.rs", "当前版")];
    let latest = call!(c, &bob, update_snippet, edits.clone());
    assert_eq!(latest.version, 2);
    assert_eq!(latest.files, edits.files);
    assert_eq!(call!(c, &bob, get_snippet, key(&one)), one);
    assert_eq!(
        call!(c, &bob, list_snippet_versions, history(&one, 1)).snippets[0].version,
        2
    );
    let old_hits = call!(c, &bob, list_snippets, query("", "说明.md"));
    assert_eq!(old_hits.snippets.len(), 1);
    assert_eq!(old_hits.snippets[0].id, two.id);
    assert_eq!(
        c.update_snippet(req(&bob, edits)).await.unwrap_err().code(),
        Code::Aborted
    );
    assert_eq!(
        c.delete_snippet(req(&bob, key(&one)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );

    for files in [
        vec![],
        vec![file("../outside", "")],
        vec![file("bad\\path", "")],
        vec![file("main.rs", ""), file("MAIN.rs", "")],
        vec![file("a", "bad\0")],
        (0..17).map(|n| file(&format!("{n}"), "")).collect(),
    ] {
        let mut new = sample("");
        new.files = files;
        assert_eq!(
            c.create_snippet(req(&bob, new)).await.unwrap_err().code(),
            Code::InvalidArgument
        );
    }
    let mut invalid = patch(&latest);
    invalid.files = vec![file("a", &"t".repeat(256 * 1024)), file("b", "!")];
    assert_eq!(
        c.update_snippet(req(&bob, invalid))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
    assert_eq!(
        call!(
            c,
            &bob,
            get_snippet,
            SnippetKey {
                version: 0,
                ..key(&latest)
            }
        ),
        latest
    );
    call!(c, &bob, delete_snippet, key(&latest));
    assert_eq!(
        c.get_snippet(req(&bob, key(&one)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_snippet_versions(req(&bob, history(&one, 0)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
}

#[tokio::test]
async fn sharing_scopes_revocation_and_archive() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let repo = call!(
        c,
        &alice,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let shared = call!(c, &alice, create_snippet, sample("alice/demo"));
    let private = call!(c, &alice, create_snippet, sample(""));
    assert_eq!(repo.id, shared.repo);
    assert_eq!(
        c.get_snippet(req(
            &alice,
            SnippetKey {
                repo: repo.id.clone(),
                ..key(&private)
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::NotFound
    );
    assert_eq!(
        c.get_snippet(req(
            &alice,
            SnippetKey {
                repo: String::new(),
                ..key(&shared)
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::NotFound
    );
    let grant = Grant {
        repo: repo.id.clone(),
        login: "bob".into(),
        role: 1,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant.clone());
    assert_eq!(call!(c, &bob, get_snippet, key(&shared)), shared);
    assert_eq!(
        c.update_snippet(req(&bob, patch(&shared)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.delete_snippet(req(&bob, key(&shared)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    call!(
        c,
        &alice,
        set_collaborator,
        Grant {
            role: 3,
            ..grant.clone()
        }
    );
    let read = call!(
        c,
        &alice,
        mint_token,
        TokenSpec {
            repo: repo.id.clone(),
            role: 3,
            scopes: vec!["code:read".into()],
            ..Default::default()
        }
    );
    assert_eq!(call!(c, &read.token, get_snippet, key(&shared)), shared);
    assert_eq!(
        c.get_snippet(req(&read.token, key(&private)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.create_snippet(req(&read.token, sample(&repo.id)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let write = call!(
        c,
        &bob,
        mint_token,
        TokenSpec {
            repo: repo.id.clone(),
            role: 3,
            scopes: vec!["code:write".into()],
            ..Default::default()
        }
    );
    assert_eq!(
        c.update_snippet(req(&write.token, patch(&shared)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let edited = call!(c, &bob, update_snippet, patch(&shared));
    assert_eq!(edited.owner, "alice");
    assert_eq!(edited.editor, "bob");
    assert_eq!(edited.files, shared.files);
    call!(c, &alice, set_collaborator, Grant { role: 0, ..grant });
    assert_eq!(
        c.get_snippet(req(&bob, key(&shared)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_snippet_versions(req(&bob, history(&shared, 0)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.list_snippets(req(&bob, query(&repo.id, "")))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.delete_snippet(req(&write.token, key(&edited)))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let repo = call!(
        c,
        &alice,
        update_repository,
        RepoPatch {
            repo: repo.id,
            version: repo.version,
            archived: Some(true),
            ..Default::default()
        }
    );
    assert_eq!(call!(c, &alice, get_snippet, key(&shared)), shared);
    assert_eq!(
        c.create_snippet(req(&alice, sample(&repo.id)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.update_snippet(req(&alice, patch(&edited)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        c.delete_snippet(req(&alice, key(&edited)))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    call!(
        c,
        &alice,
        update_repository,
        RepoPatch {
            repo: repo.id.clone(),
            version: repo.version,
            archived: Some(false),
            ..Default::default()
        }
    );
    call!(c, &alice, delete_snippet, key(&edited));
    let events = call!(
        c,
        &alice,
        list_events,
        EventQuery {
            repo: repo.id,
            ..Default::default()
        }
    );
    let changes = events
        .events
        .iter()
        .filter(|e| e.action.starts_with("snippet."))
        .map(|e| {
            assert_eq!(e.detail, shared.id);
            e.action.as_str()
        })
        .collect::<Vec<_>>();
    assert_eq!(
        changes,
        ["snippet.created", "snippet.updated", "snippet.deleted"]
    );
}

#[tokio::test]
async fn snippet_cli() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let (server, mut c) = start(&dir.join("data")).await;
    let token = activate(&mut c).await;
    let repo = call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    fs::write(dir.join("one.rs"), "fn one() {}\n").unwrap();
    fs::write(dir.join("two.md"), "用法\n").unwrap();
    let og = |args: &[&str], success: bool| -> Value {
        let mut command = Command::new(env!("CARGO_BIN_EXE_og"));
        for (name, _) in env::vars_os() {
            if name.to_string_lossy().starts_with("OPENGIT_") {
                command.env_remove(name);
            }
        }
        let output = command
            .current_dir(dir)
            .env("HOME", dir)
            .env("OPENGIT_TOKEN", &token)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .args(["--json", "snippet"])
            .args(args)
            .output()
            .unwrap();
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(!stderr.contains(&token));
        assert_eq!(output.status.success(), success, "{args:?} {stderr}");
        if success {
            serde_json::from_slice(&output.stdout).unwrap()
        } else {
            assert!(output.stdout.is_empty());
            Value::Null
        }
    };
    og(
        &["create", "-R", "", "-t", "范围无效", "-f", "one.rs"],
        false,
    );
    assert_eq!(og(&["list"], true), serde_json::json!([]));
    let private = og(
        &["create", "-t", "个人", "-f", "one.rs", "-f", "two.md"],
        true,
    );
    let id = private["id"].as_str().unwrap();
    assert_eq!(private["repo"], "");
    assert_eq!(private["files"][1]["content"], "用法\n");
    assert_eq!(og(&["list", "-q", "one()"], true)[0]["id"], id);
    assert_eq!(
        og(&["edit", id, "--version", "1", "-f", "two.md"], true)["version"],
        2
    );
    assert_eq!(og(&["view", id, "--version", "1"], true), private);
    assert_eq!(
        og(&["view", id], true)["files"].as_array().unwrap().len(),
        1
    );
    assert_eq!(og(&["history", id, "--after", "1"], true)[0]["version"], 2);
    og(&["delete", id, "--version", "2"], false);
    og(&["delete", id, "--version", "1", "--yes"], false);
    og(&["delete", id, "--version", "2", "--yes"], true);
    og(&["view", id], false);
    let shared = og(
        &["create", "-R", "alice/demo", "-t", "共享", "-f", "one.rs"],
        true,
    );
    assert_eq!(shared["repo"], repo.id);
    assert!(og(&["list"], true).as_array().unwrap().is_empty());
    assert_eq!(
        og(&["list", "-R", "alice/demo"], true)[0]["id"],
        shared["id"]
    );
}
