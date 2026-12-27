// [INPUT]: 真实 OpenGit 进程、组织 gRPC 请求和 Git 客户端
// [OUTPUT]: 组织通知读写权限、改名与重建、历史地址保留和非空删除约束的回归验证
// [POS]: 只使用临时数据目录，不依赖已有账号或数据库
// [PROTOCOL]: Update this header, then check AGENTS.md

use super::*;
use tonic::Code;

#[tokio::test]
async fn scoped_members_and_policy_tokens_cover_organization_scm() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let owner = activate(&mut c).await;
    let org = call!(
        c,
        &owner,
        create_organization,
        Org {
            name: "acme".into(),
            ..Default::default()
        }
    );
    let bob = invite(&mut c, &owner).await;
    let scoped = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec![
                "members:read".into(),
                "members:write".into(),
                "policy:read".into(),
                "policy:write".into(),
            ],
            ..Default::default()
        }
    )
    .token;

    let low_role = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            role: 1,
            scopes: vec!["members:write".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(
        c.set_member(req(
            &low_role,
            Member {
                org: org.name.clone(),
                login: "bob".into(),
                role: "member".into(),
                ..Default::default()
            },
        ))
        .await
        .unwrap_err()
        .code(),
        Code::PermissionDenied
    );

    assert_eq!(
        call!(c, &scoped, list_members, org.clone())
            .members
            .into_iter()
            .map(|member| member.login)
            .collect::<Vec<_>>(),
        vec!["alice".to_owned()]
    );
    call!(
        c,
        &scoped,
        set_member,
        Member {
            org: org.name.clone(),
            login: "bob".into(),
            role: "member".into(),
            ..Default::default()
        }
    );
    for team in ["dev", "ops"] {
        call!(
            c,
            &scoped,
            set_team_member,
            Member {
                org: org.name.clone(),
                login: "bob".into(),
                team: team.into(),
                role: "member".into(),
            }
        );
    }
    call!(
        c,
        &scoped,
        set_team_parent,
        TeamParent {
            org: org.name.clone(),
            parent: "dev".into(),
            child: "ops".into(),
            ..Default::default()
        }
    );
    call!(
        c,
        &scoped,
        set_org_default,
        OrgDefault {
            org: org.name.clone(),
            role: 2,
        }
    );
    assert_eq!(call!(c, &scoped, get_org_policy, org.clone()).role, 2);

    let mut settings = call!(c, &scoped, get_org_notification_settings, org.clone());
    settings.email_enabled = false;
    assert_eq!(
        call!(
            c,
            &scoped,
            update_org_notification_settings,
            settings.clone()
        ),
        settings
    );
    assert_eq!(
        call!(c, &bob, get_org_notification_settings, org).email_enabled,
        false
    );
}

#[tokio::test]
async fn notification_settings_follow_membership_and_organization_identity() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let owner = activate(&mut c).await;
    let bob = invite(&mut c, &owner).await;
    let org = Org {
        name: "acme".into(),
        ..Default::default()
    };
    call!(c, &owner, create_organization, org.clone());
    let mut settings = call!(c, &owner, get_org_notification_settings, org.clone());
    assert_eq!(settings.org, org.name);
    assert!(settings.email_enabled);
    settings.email_enabled = false;
    assert_eq!(
        call!(
            c,
            &owner,
            update_org_notification_settings,
            settings.clone()
        ),
        settings
    );
    call!(
        c,
        &owner,
        set_member,
        Member {
            org: org.name.clone(),
            login: "bob".into(),
            role: "member".into(),
            ..Default::default()
        }
    );
    assert_eq!(
        call!(c, &bob, get_org_notification_settings, org.clone()),
        settings
    );
    let enable = OrgNotificationSettings {
        org: org.name.clone(),
        email_enabled: true,
    };
    assert_eq!(
        c.update_org_notification_settings(req(&bob, enable))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let renamed = call!(
        c,
        &owner,
        rename_organization,
        OrgRename {
            org: org.name,
            name: "platform".into(),
        }
    );
    settings.org = renamed.name.clone();
    assert_eq!(
        call!(c, &bob, get_org_notification_settings, renamed.clone()),
        settings
    );
    call!(c, &owner, delete_organization, renamed.clone());
    call!(c, &owner, create_organization, renamed.clone());
    assert_eq!(
        c.get_org_notification_settings(req(&bob, renamed.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::NotFound
    );
    assert_eq!(
        c.update_org_notification_settings(req(&bob, settings))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert!(call!(c, &owner, get_org_notification_settings, renamed).email_enabled);
}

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
            ..Default::default()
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
