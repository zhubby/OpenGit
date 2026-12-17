// [INPUT]: 临时实例、两个用户和跨仓工作项
// [OUTPUT]: 项目和迭代权限、超大卡片读写、可见卡片分页、保存查询与跨引擎恢复回归
// [POS]: 验证生成的 gRPC 客户端与实际服务进程
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[tokio::test]
async fn board_visibility_and_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let (server, mut c) = start(&root).await;
    let alice = activate(&mut c).await;
    let bob = invite(&mut c, &alice).await;
    let org = Org {
        name: "team".into(),
        ..Default::default()
    };
    call!(c, &alice, create_organization, org.clone());
    let private = call!(
        c,
        &alice,
        create_project,
        NewProject {
            name: "personal".into(),
            ..Default::default()
        }
    );
    let board = call!(
        c,
        &alice,
        create_project,
        NewProject {
            name: "launch".into(),
            owner: org.name.clone(),
            description: "发布计划".into(),
        }
    );
    let key = ProjectKey {
        project: board.id.clone(),
    };
    assert_eq!(board.version, 1);
    assert_eq!(call!(c, &alice, get_project, key.clone()), board);
    assert_eq!(
        c.get_project(req(&bob, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let mut member = Member {
        org: org.name.clone(),
        login: "bob".into(),
        role: "member".into(),
        ..Default::default()
    };
    call!(c, &alice, set_member, member.clone());
    assert_eq!(
        call!(
            c,
            &bob,
            list_projects,
            ProjectQuery {
                limit: 1,
                ..Default::default()
            }
        )
        .projects,
        std::slice::from_ref(&board)
    );
    assert_eq!(
        c.get_project(req(
            &bob,
            ProjectKey {
                project: private.id
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::NotFound
    );
    assert_eq!(
        call!(c, &bob, list_project_columns, key.clone())
            .columns
            .len(),
        3
    );
    assert_eq!(
        c.delete_project(req(&bob, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.delete_organization(req(&alice, org.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(
        call!(
            c,
            &alice,
            list_projects,
            ProjectQuery {
                after: private.cursor,
                ..Default::default()
            }
        )
        .projects,
        std::slice::from_ref(&board)
    );
    let schedule = NewProjectIteration {
        project: board.id.clone(),
        name: "Sprint 1".into(),
        start: 100,
        end: 200,
    };
    assert_eq!(
        c.create_project_iteration(req(&bob, schedule.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let iteration = call!(c, &alice, create_project_iteration, schedule);
    let extend = ProjectIterationPatch {
        project: board.id.clone(),
        id: iteration.id,
        version: iteration.version,
        end: Some(300),
        ..Default::default()
    };
    let iteration = call!(c, &alice, update_project_iteration, extend.clone());
    assert_eq!(iteration.version, 2);
    assert_eq!(
        c.update_project_iteration(req(&alice, extend))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    let mut cards = Vec::new();
    for (repo, number) in [("secret", 1), ("visible", 1), ("visible", 2)] {
        if number == 1 {
            call!(
                c,
                &alice,
                create_repository,
                NewRepo {
                    name: repo.into(),
                    ..Default::default()
                }
            );
        }
        let item = call!(
            c,
            &alice,
            create_issue,
            NewItem {
                repo: format!("alice/{repo}"),
                title: format!("{repo}-{number}"),
                ..Default::default()
            }
        );
        let card = call!(
            c,
            &alice,
            add_project_item,
            ProjectItemInput {
                project: board.id.clone(),
                repo: item.repo.clone(),
                number,
                column: 1,
                note: format!("note-{repo}"),
                iteration: if number == 1 { iteration.id } else { 0 },
            }
        );
        assert_eq!(card.item.as_ref(), Some(&item));
        cards.push(card);
    }
    let grant = Grant {
        repo: "alice/visible".into(),
        login: "bob".into(),
        role: 1,
        ..Default::default()
    };
    call!(c, &alice, set_collaborator, grant.clone());
    for token in [
        TokenSpec {
            repo: "alice/visible".into(),
            role: 5,
            ..Default::default()
        },
        TokenSpec {
            role: 5,
            scopes: vec!["issues:write".into()],
            ..Default::default()
        },
        TokenSpec {
            role: 1,
            ..Default::default()
        },
    ] {
        let restricted = call!(c, &alice, mint_token, token);
        assert_eq!(
            c.delete_project(req(&restricted.token, key.clone()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.list_projects(req(&restricted.token, ProjectQuery::default()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
    }
    let target = call!(
        c,
        &alice,
        create_project_column,
        NewProjectColumn {
            project: board.id.clone(),
            name: "QA".into()
        }
    );
    let target = call!(
        c,
        &alice,
        update_project_column,
        ProjectColumnPatch {
            project: board.id.clone(),
            id: target.id,
            name: Some("验收".into()),
            position: Some(0)
        }
    );
    let edit = ProjectItemPatch {
        project: board.id.clone(),
        id: cards[1].id,
        column: Some(target.id),
        position: Some(cards[2].position + 10),
        note: Some("已审核".into()),
        iteration: None,
    };
    assert_eq!(
        c.update_project_item(req(&bob, edit.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    cards[1] = call!(c, &alice, update_project_item, edit);
    assert_eq!(cards[1].column, target.id);
    assert_eq!(cards[1].iteration, iteration.id);
    let scheduled = ProjectItemsQuery {
        project: board.id.clone(),
        iteration: Some(iteration.id),
        limit: 1,
        ..Default::default()
    };
    assert_eq!(
        call!(c, &bob, list_project_items, scheduled.clone()).items,
        std::slice::from_ref(&cards[1])
    );
    let backlog = ProjectItemsQuery {
        iteration: Some(0),
        ..scheduled.clone()
    };
    assert_eq!(
        call!(c, &bob, list_project_items, backlog.clone()).items,
        std::slice::from_ref(&cards[2])
    );
    let invalid = ProjectItemsQuery {
        after: cards[1].id,
        ..backlog
    };
    assert_eq!(
        c.list_project_items(req(&bob, invalid))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    let used = ProjectIterationKey {
        project: board.id.clone(),
        id: iteration.id,
    };
    assert_eq!(
        c.delete_project_iteration(req(&alice, used))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(cards[1].note, "已审核");
    let target_key = ProjectColumnKey {
        project: board.id.clone(),
        id: target.id,
    };
    assert_eq!(
        c.delete_project_column(req(&alice, target_key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert!(cards[0].position < cards[2].position);
    assert!(cards[2].position < cards[1].position);
    let page = ProjectItemsQuery {
        project: board.id.clone(),
        limit: 1,
        ..Default::default()
    };
    assert_eq!(
        call!(c, &bob, list_project_items, page.clone()).items,
        [cards[2].clone()]
    );
    let next = ProjectItemsQuery {
        after: cards[2].id,
        ..page.clone()
    };
    assert_eq!(
        call!(c, &bob, list_project_items, next.clone()).items,
        [cards[1].clone()]
    );
    call!(c, &alice, set_collaborator, Grant { role: 0, ..grant });
    assert!(
        call!(c, &bob, list_project_items, page.clone())
            .items
            .is_empty()
    );
    assert_eq!(
        c.list_project_items(req(&bob, next))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert!(
        call!(c, &bob, list_project_items, scheduled)
            .items
            .is_empty()
    );
    member.role = "remove".into();
    call!(c, &alice, set_member, member);
    assert_eq!(
        c.get_project(req(&bob, key.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    call!(
        c,
        &alice,
        rename_organization,
        OrgRename {
            org: org.name,
            name: "renamed".into()
        }
    );
    let renamed = call!(
        c,
        &alice,
        get_project,
        ProjectKey {
            project: "renamed/launch".into()
        }
    );
    assert_eq!(renamed.id, board.id);
    let close = ProjectPatch {
        project: board.id.clone(),
        version: renamed.version,
        closed: Some(true),
        ..Default::default()
    };
    let closed = call!(c, &alice, update_project, close.clone());
    assert_eq!(
        c.update_project(req(&alice, close))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        call!(
            c,
            &alice,
            list_projects,
            ProjectQuery {
                closed: true,
                ..Default::default()
            }
        )
        .projects,
        std::slice::from_ref(&closed)
    );
    let remove = ProjectItemKey {
        project: board.id.clone(),
        id: cards[1].id,
    };
    assert_eq!(
        c.delete_project_item(req(&alice, remove.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );

    let file = FileChange {
        repo: "alice/visible".into(),
        path: "plan.txt".into(),
        branch: "main".into(),
        content: "迭代计划".as_bytes().to_vec(),
        message: "plan".into(),
        ..Default::default()
    };
    call!(c, &alice, commit_file, file);
    let saved = call!(
        c,
        &alice,
        save_search,
        SavedSearch {
            name: "roadmap".into(),
            search: Some(CodeSearch {
                repos: vec!["alice/visible".into()],
                query: "迭代".into(),
                ..Default::default()
            }),
            ..Default::default()
        }
    );
    drop(c);
    drop(server);
    let backup = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    for (op, path) in [("backup", &root), ("restore", &dest), ("verify", &dest)] {
        let mut cmd = Command::new(SERVER);
        if path == &dest {
            restored_database(&mut cmd);
        }
        assert!(
            cmd.env("OPENGIT_DATA", path)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .arg(op)
                .arg(&backup)
                .status()
                .unwrap()
                .success(),
            "{op}"
        );
    }
    let (_server, mut c) = start(&dest).await;
    assert_eq!(call!(c, SECRET, get_project, key.clone()), closed);
    assert_eq!(
        call!(c, SECRET, list_project_iterations, key.clone()).iterations,
        [iteration]
    );
    let search_key = SearchKey {
        name: saved.name.clone(),
    };
    assert_eq!(call!(c, SECRET, get_saved_search, search_key), saved);
    let hits = call!(
        c,
        SECRET,
        run_saved_search,
        SearchRun {
            name: saved.name,
            ..Default::default()
        }
    )
    .hits;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].snippet, "迭代计划");
    assert_eq!(
        call!(c, SECRET, list_project_columns, key.clone()).columns[0],
        target
    );
    let restored = call!(
        c,
        SECRET,
        list_project_items,
        ProjectItemsQuery { limit: 10, ..page }
    );
    assert_eq!(
        restored.items,
        [cards[0].clone(), cards[2].clone(), cards[1].clone()]
    );
    call!(
        c,
        SECRET,
        update_project,
        ProjectPatch {
            project: board.id,
            version: closed.version,
            closed: Some(false),
            ..Default::default()
        }
    );
    call!(c, SECRET, delete_project_item, remove);
    call!(c, SECRET, delete_project_column, target_key);
    call!(c, SECRET, delete_project, key.clone());
    assert_eq!(
        c.get_project(req(SECRET, key)).await.unwrap_err().code(),
        Code::NotFound
    );
    call!(
        c,
        SECRET,
        delete_organization,
        Org {
            name: "renamed".into(),
            ..Default::default()
        }
    );
}

#[tokio::test]
async fn first_custom_column_has_a_fresh_id() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let alice = activate(&mut c).await;
    let board = call!(
        c,
        &alice,
        create_project,
        NewProject {
            name: "first".into(),
            ..Default::default()
        }
    );
    let new = NewProjectColumn {
        project: board.id.clone(),
        name: "Review".into(),
    };
    let custom = call!(c, &alice, create_project_column, new.clone());
    let columns = call!(
        c,
        &alice,
        list_project_columns,
        ProjectKey {
            project: board.id.clone()
        }
    )
    .columns;
    assert_eq!(columns.len(), 4);
    assert_eq!(columns.last(), Some(&custom));
    assert!(!columns[..3].iter().any(|column| column.id == custom.id));
    call!(
        c,
        &alice,
        delete_project_column,
        ProjectColumnKey {
            project: board.id,
            id: custom.id
        }
    );
    let replacement = call!(c, &alice, create_project_column, new);
    assert_ne!(custom.id, replacement.id);
}

#[tokio::test]
async fn oversized_card_remains_editable() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(&tmp.path().join("data")).await;
    let token = activate(&mut c).await;
    let repo = call!(
        c,
        &token,
        create_repository,
        NewRepo {
            name: "large".into(),
            ..Default::default()
        }
    )
    .id;
    let project = call!(
        c,
        &token,
        create_project,
        NewProject {
            name: "board".into(),
            ..Default::default()
        }
    )
    .id;
    // 工作项本身能读回，叠加卡片备注后超过默认的 gRPC 响应上限。
    let label = "x".repeat(65_460);
    call!(
        c,
        &token,
        put_label,
        Label {
            repo: repo.clone(),
            name: label.clone(),
            ..Default::default()
        }
    );
    let issue = call!(
        c,
        &token,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "large".into(),
            labels: vec![label; 64],
            ..Default::default()
        }
    );
    let card = call!(
        c,
        &token,
        add_project_item,
        ProjectItemInput {
            repo: repo.clone(),
            project: project.clone(),
            number: issue.number,
            column: 1,
            note: "n".repeat(8192),
            ..Default::default()
        }
    );
    assert!(card.item.is_none());
    let updated = call!(
        c,
        &token,
        update_project_item,
        ProjectItemPatch {
            project: project.clone(),
            id: card.id,
            column: Some(2),
            ..Default::default()
        }
    );
    assert_eq!(updated.column, 2);
    assert_eq!(updated.note, card.note);
    assert!(updated.item.is_none());
    let page = call!(
        c,
        &token,
        list_project_items,
        ProjectItemsQuery {
            project,
            ..Default::default()
        }
    );
    assert_eq!(page.items, [updated]);
    let current = call!(
        c,
        &token,
        get_item,
        ItemKey {
            repo,
            number: issue.number
        }
    );
    assert_eq!(current.labels, issue.labels);
}
