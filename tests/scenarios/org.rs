// [INPUT]: 真实 OpenGit 进程、组织 gRPC 请求和 Git 客户端
// [OUTPUT]: 组织改名、历史地址保留和非空删除约束的回归验证
// [POS]: 只使用临时数据目录，不依赖已有账号或数据库
// [PROTOCOL]: Update this header, then check AGENTS.md

use super::*;
use tonic::Code;

#[tokio::test]
async fn rename_preserves_git_history_and_delete_requires_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut client) = start(&root.join("data")).await;
    let token = activate(&mut client).await;
    let org = call!(
        client,
        &token,
        create_organization,
        Org {
            name: "acme".into(),
            description: "before".into(),
        }
    );
    call!(
        client,
        &token,
        create_organization,
        Org {
            name: "empty".into(),
            ..Default::default()
        }
    );
    let repo = call!(
        client,
        &token,
        create_repository,
        NewRepo {
            owner: org.name.clone(),
            name: "demo".into(),
            ..Default::default()
        }
    );
    let bob = invite(&mut client, &token).await;
    call!(
        client,
        &token,
        set_member,
        Member {
            org: org.name.clone(),
            login: "bob".into(),
            role: "member".into(),
            ..Default::default()
        }
    );
    call!(
        client,
        &token,
        set_team_member,
        Member {
            org: org.name.clone(),
            login: "bob".into(),
            team: "dev".into(),
            role: "member".into(),
        }
    );
    call!(
        client,
        &token,
        set_collaborator,
        Grant {
            repo: repo.id.clone(),
            team: "dev".into(),
            role: 3,
            ..Default::default()
        }
    );
    let renamed = call!(
        client,
        &token,
        rename_organization,
        OrgRename {
            org: "acme".into(),
            name: "platform".into(),
        }
    );
    assert_eq!(renamed.name, "platform");
    assert_eq!(
        call!(
            client,
            &bob,
            get_repository,
            Repo {
                repo: "platform/demo".into()
            }
        )
        .role,
        3
    );
    assert_eq!(
        call!(
            client,
            &token,
            get_repository,
            Repo {
                repo: "platform/demo".into()
            }
        )
        .id,
        repo.id
    );
    assert_eq!(
        client
            .get_repository(req(
                &token,
                Repo {
                    repo: "acme/demo".into()
                }
            ))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );

    let clone_dir = root.join("clone");
    let url = format!("opengit://{}/acme/demo", server.1);
    let out = git(root, &server.1, &token, &["clone", &url, "clone"], true);
    assert!(out.is_empty(), "clone output: {out}");

    let error = client
        .delete_organization(req(
            &token,
            Org {
                name: "platform".into(),
                ..Default::default()
            },
        ))
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::FailedPrecondition);
    assert!(clone_dir.join(".git").exists());

    call!(
        client,
        &token,
        delete_organization,
        Org {
            name: "empty".into(),
            ..Default::default()
        }
    );
}
