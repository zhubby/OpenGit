// [INPUT]: 临时 OpenGit 实例、仓库路径规则和代码读写请求
// [OUTPUT]: 可达提交和仓库身份、提交详情和补丁、路径 allow/deny、规则变更后的目录与搜索过滤、显式拒绝优先级和批量提交原子性回归
// [POS]: 复用真实 gRPC 服务验证路径规则贯穿代码查询与提交入口
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use tonic::Code;

fn change(repo: &str, path: &str, expected: &str, content: &[u8]) -> FileChange {
    FileChange {
        repo: repo.into(),
        branch: "main".into(),
        path: path.into(),
        expected: expected.into(),
        message: "path policy test".into(),
        content: content.to_vec(),
        ..Default::default()
    }
}

fn rule(repo: &str, pattern: &str, action: &str, effect: &str, priority: i64) -> PathRule {
    PathRule {
        repo: repo.into(),
        pattern: pattern.into(),
        subject: "*".into(),
        action: action.into(),
        effect: effect.into(),
        priority,
        ..Default::default()
    }
}

#[tokio::test]
async fn commit_details_and_patches_require_reachable_ids_and_unrestricted_reads() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "commit-view".into(),
            ..Default::default()
        }
    )
    .id;
    let root = call!(c, &a, commit_file, change(&repo, "first", "", b"one\n"));
    let mut next = change(&repo, "second", &root.oid, b"two\n");
    next.message = "Change 2\n\n详细说明".into();
    let tip = call!(c, &a, commit_file, next);
    let query = |action: &str, revision: &str| CodeQuery {
        repo: repo.clone(),
        revision: revision.into(),
        action: action.into(),
        ..Default::default()
    };
    let detail = call!(c, &a, read_code, query("commit", &tip.oid));
    assert_eq!(detail.oid, tip.oid);
    assert_eq!(detail.repository_id, repo);
    assert_eq!(detail.owner, "alice");
    assert!(!detail.truncated);
    let value: serde_json::Value = serde_json::from_slice(&detail.data).unwrap();
    assert_eq!(value["oid"], tip.oid);
    assert_eq!(value["parents"], serde_json::json!([root.oid]));
    assert_eq!(value["author"], "alice");
    assert!(value["created"].as_str().unwrap().parse::<i64>().unwrap() > 0);
    assert_eq!(value["summary"], "Change 2");
    assert_eq!(value["message"], "Change 2\n\n详细说明");
    let initial = call!(c, &a, read_code, query("commit-diff", &root.oid));
    let patch = String::from_utf8(initial.data).unwrap();
    assert!(patch.contains("--- /dev/null\n+++ b/first") && patch.contains("+one\n"));
    let update = call!(
        c,
        &a,
        read_code,
        CodeQuery {
            base: root.oid.clone(),
            ..query("commit-diff", &tip.oid)
        }
    );
    let patch = String::from_utf8(update.data).unwrap();
    assert!(patch.contains("+two\n") && !patch.contains("first"));
    let non_parent = CodeQuery {
        base: tip.oid.clone(),
        ..query("commit-diff", &root.oid)
    };
    let error = c.read_code(req(&a, non_parent)).await.unwrap_err();
    assert_eq!(error.code(), Code::NotFound);
    for action in ["commit", "commit-diff"] {
        let error = c
            .read_code(req(&a, query(action, "main")))
            .await
            .unwrap_err();
        assert_eq!(error.code(), Code::InvalidArgument);
        let error = c
            .read_code(req(&a, query(action, &"0".repeat(40))))
            .await
            .unwrap_err();
        assert_eq!(error.code(), Code::NotFound);
    }
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "first", "read", "deny", 0)
    );
    for action in ["log", "commit", "commit-diff"] {
        for path in ["", "second"] {
            let request = CodeQuery {
                path: path.into(),
                ..query(action, &tip.oid)
            };
            let error = c.read_code(req(&a, request)).await.unwrap_err();
            assert_eq!(error.code(), Code::FailedPrecondition);
        }
    }
}

#[tokio::test]
async fn path_rules_enforce_explicit_deny_and_directory_boundaries() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "path-policy".into(),
            ..Default::default()
        }
    )
    .id;
    let first = call!(
        c,
        &a,
        commit_file,
        change(&repo, "src/private.txt", "", b"secret")
    );
    let second = call!(
        c,
        &a,
        commit_file,
        change(&repo, "src/private.txt.bak", &first.oid, b"safe")
    );

    // A deny applies even when a higher-priority allow also matches.
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "src/private.txt", "read", "deny", 0)
    );
    let resolved = call!(
        c,
        &a,
        read_code,
        CodeQuery {
            repo: repo.clone(),
            action: "resolve".into(),
            revision: "main".into(),
            ..Default::default()
        }
    );
    assert_eq!(resolved.repository_id, repo);
    assert_eq!(resolved.owner, "alice");
    assert_eq!(resolved.oid, second.oid);
    assert!(resolved.data.is_empty() && !resolved.truncated);
    // The exact file rule does not bleed into a similarly named sibling.
    let sibling = call!(
        c,
        &a,
        read_code,
        CodeQuery {
            repo: repo.clone(),
            action: "file".into(),
            revision: second.oid.clone(),
            path: "src/private.txt.bak".into(),
            ..Default::default()
        }
    );
    assert_eq!(sibling.repository_id, repo);
    assert_eq!(sibling.owner, "alice");
    assert_eq!(sibling.data, b"safe");

    let scoped = |action: &str| CodeQuery {
        repo: repo.clone(),
        action: action.into(),
        revision: "main".into(),
        path: "src".into(),
        query: "s".into(),
        ..Default::default()
    };
    for action in ["tree", "search"] {
        let data = call!(c, &a, read_code, scoped(action)).data;
        let text = String::from_utf8(data).unwrap();
        assert_eq!(text.lines().count(), 1);
        assert!(text.contains("private.txt.bak"));
    }

    // A deny applies even when a higher-priority allow also matches.
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "src/private.txt", "read", "allow", 100)
    );
    let denied = c
        .read_code(req(
            &a,
            CodeQuery {
                repo: repo.clone(),
                action: "file".into(),
                revision: "main".into(),
                path: "src/private.txt".into(),
                ..Default::default()
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(denied.code(), Code::PermissionDenied);
    for action in ["tree", "search"] {
        assert!(call!(c, &a, read_code, scoped(action)).data.is_empty());
    }
}

#[tokio::test]
async fn path_rules_make_mixed_file_commits_atomic() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "path-write".into(),
            ..Default::default()
        }
    )
    .id;
    let base = call!(
        c,
        &a,
        commit_file,
        change(&repo, "allowed.txt", "", b"base")
    );
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "blocked.txt", "write", "deny", 0)
    );

    let mixed = FileBatch {
        files: vec![
            change(&repo, "allowed.txt", &base.oid, b"new"),
            change(&repo, "blocked.txt", &base.oid, b"secret"),
        ],
    };
    let status = c.commit_files(req(&a, mixed)).await.unwrap_err();
    assert_eq!(status.code(), Code::PermissionDenied);

    // The denied member prevents the entire batch from moving the branch.
    let unchanged = call!(
        c,
        &a,
        read_code,
        CodeQuery {
            repo: repo.clone(),
            action: "file".into(),
            revision: "main".into(),
            path: "allowed.txt".into(),
            ..Default::default()
        }
    );
    assert_eq!(unchanged.data, b"base");
    let advanced = call!(
        c,
        &a,
        commit_file,
        change(&repo, "allowed.txt", &base.oid, b"new")
    );
    assert_ne!(advanced.oid, base.oid);
}

#[tokio::test]
async fn path_rules_recheck_both_sides_of_rename() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "path-rename".into(),
            ..Default::default()
        }
    )
    .id;
    let base = call!(
        c,
        &a,
        commit_file,
        change(&repo, "private.txt", "", b"secret")
    );

    // Build a rename on an unrestricted staging branch first. The later ref
    // update must inspect both the old and new tree paths.
    call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/staging".into(),
            expected: "".into(),
            target: base.oid.clone(),
        }
    );
    let renamed = call!(
        c,
        &a,
        commit_files,
        FileBatch {
            files: vec![
                FileChange {
                    repo: repo.clone(),
                    branch: "staging".into(),
                    path: "private.txt".into(),
                    expected: base.oid.clone(),
                    message: "rename protected file".into(),
                    delete: true,
                    ..Default::default()
                },
                FileChange {
                    repo: repo.clone(),
                    branch: "staging".into(),
                    path: "public.txt".into(),
                    expected: base.oid.clone(),
                    message: "rename protected file".into(),
                    content: b"secret".to_vec(),
                    ..Default::default()
                },
            ]
        }
    );
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "private.txt", "write", "deny", 0)
    );
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "public.txt", "write", "allow", 0)
    );

    let status = c
        .change_ref(req(
            &a,
            RefChange {
                repo: repo.clone(),
                name: "refs/heads/main".into(),
                expected: base.oid,
                target: renamed.oid,
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(status.code(), Code::PermissionDenied);
    let head = call!(
        c,
        &a,
        read_code,
        CodeQuery {
            repo,
            action: "refs".into(),
            ..Default::default()
        }
    );
    assert!(String::from_utf8_lossy(&head.data).contains("refs/heads/main"));
}

#[tokio::test]
async fn path_rules_match_nested_glob_directories_and_ref_deletes() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "path-glob-delete".into(),
            ..Default::default()
        }
    )
    .id;
    let base = call!(
        c,
        &a,
        commit_file,
        change(&repo, "src/team/private/key.txt", "", b"secret")
    );
    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "src/*/private", "read", "deny", 0)
    );
    let denied = c
        .read_code(req(
            &a,
            CodeQuery {
                repo: repo.clone(),
                action: "file".into(),
                revision: base.oid.clone(),
                path: "src/team/private/key.txt".into(),
                ..Default::default()
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(denied.code(), Code::PermissionDenied);

    call!(
        c,
        &a,
        set_path_rule,
        rule(&repo, "src/*/private", "write", "deny", 0)
    );
    let deleted = c
        .change_ref(req(
            &a,
            RefChange {
                repo: repo.clone(),
                name: "refs/heads/main".into(),
                expected: base.oid,
                target: String::new(),
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(deleted.code(), Code::PermissionDenied);
}
