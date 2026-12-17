// [INPUT]: 真实 Git、临时 Ed25519 个人及部署密钥和两个账号
// [OUTPUT]: 组织与团队授权、部署密钥轮换身份、保护规则、签名、CODEOWNERS 与合并检查的端到端回归
// [POS]: 共享真实服务进程和回环 SSH、HTTP、gRPC 访问
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{native::native_git, *};

fn keypair(root: &Path) -> String {
    assert!(
        Command::new("ssh-keygen")
            .current_dir(root)
            .args(["-q", "-t", "ed25519", "-N", "", "-f", "client"])
            .status()
            .unwrap()
            .success()
    );
    fs::read_to_string(root.join("client.pub")).unwrap()
}

#[tokio::test]
async fn deploy_key_is_scoped_and_revoked() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (_server, mut c, addresses) = launch(&root.join("data"), true).await;
    let a = activate(&mut c).await;
    for name in ["service", "other"] {
        call!(
            c,
            &a,
            create_repository,
            NewRepo {
                name: name.into(),
                readme: true,
                ..Default::default()
            }
        );
    }
    let ssh = format!("ssh://git@{}/alice/service.git", addresses[1]);
    let other = format!("ssh://git@{}/alice/other.git", addresses[1]);
    let repo = Repo {
        repo: "alice/service".into(),
    };
    let key = DeployKey {
        repo: repo.repo.clone(),
        public_key: keypair(root),
        title: "builder".into(),
        ..Default::default()
    };
    let read = call!(c, &a, add_deploy_key, key.clone());
    let b = invite(&mut c, &a).await;
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: repo.repo.clone(),
            role: 5,
            login: "bob".into(),
            ..Default::default()
        }
    );
    let replacement = tempfile::tempdir().unwrap();
    let rotated = DeployKey {
        public_key: keypair(replacement.path()),
        ..read.clone()
    };
    assert_eq!(
        c.rotate_deploy_key(req(&b, rotated))
            .await
            .err()
            .map(|e| e.code()),
        Some(Code::PermissionDenied)
    );
    assert!(call!(c, &a, list_key_usage, Empty {}).keys.is_empty());
    native_git(root, "", &["ls-remote", &other], false);
    native_git(root, "", &["clone", &ssh, "src"], true);
    let src = root.join("src");
    for name in ["known_hosts", "client"] {
        fs::copy(root.join(name), src.join(name)).unwrap();
    }
    native_git(
        &src,
        "",
        &["commit", "--allow-empty", "-m", "deployment"],
        true,
    );
    native_git(&src, "", &["push", "origin", "main"], false);
    let listed = call!(c, &a, list_deploy_keys, repo.clone());
    assert!(listed.keys[0].last_used > 0);
    call!(c, &a, delete_deploy_key, read);
    native_git(root, "", &["ls-remote", &ssh], false);
    call!(
        c,
        &a,
        add_deploy_key,
        DeployKey {
            writable: true,
            ..key
        }
    );
    native_git(&src, "", &["push", "origin", "main"], true);
    call!(c, &a, delete_repository, repo.clone());
    call!(c, &a, restore_repository, repo.clone());
    assert!(call!(c, &a, list_deploy_keys, repo).keys.is_empty());
    native_git(root, "", &["ls-remote", &ssh], false);
}

#[tokio::test]
async fn signed_rules_check_history_and_tags() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (_server, mut c, addresses) = launch(&root.join("data"), true).await;
    let a = activate(&mut c).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            readme: true,
            ..Default::default()
        }
    )
    .id;
    let http = format!("http://{}/alice/demo.git", addresses[0]);
    let ssh = format!("ssh://git@{}/alice/demo.git", addresses[1]);
    let key = call!(
        c,
        &a,
        add_ssh_key,
        NewSshKey {
            public_key: keypair(root),
            title: "sign".into()
        }
    );
    native_git(root, "", &["ls-remote", &ssh], true);
    assert!(call!(c, &a, list_key_usage, Empty {}).keys[0].last_used > 0);
    for pattern in ["refs/heads/stable/*", "refs/tags/v*"] {
        call!(
            c,
            &a,
            set_ref_rule,
            RefRule {
                repo: repo.clone(),
                pattern: pattern.into(),
                deny_force: true,
                deny_delete: true,
                signed: true,
                ..Default::default()
            }
        );
    }
    assert_eq!(
        call!(c, &a, list_ref_rules, Repo { repo: repo.clone() })
            .rules
            .len(),
        2
    );
    native_git(root, &a, &["clone", &http, "src"], true);
    let src = root.join("src");
    let g = |args: &[&str], success| native_git(&src, &a, args, success);
    g(&["config", "gpg.format", "ssh"], true);
    g(
        &[
            "config",
            "user.signingkey",
            root.join("client").to_str().unwrap(),
        ],
        true,
    );
    g(&["commit", "--allow-empty", "-m", "unsigned"], true);
    g(
        &["commit", "-S", "--allow-empty", "-m", "signed child"],
        true,
    );
    g(&["push", "origin", "HEAD:refs/heads/stable/v1"], false);
    g(&["reset", "--hard", "origin/main"], true);
    g(&["commit", "-S", "--allow-empty", "-m", "signed"], true);
    g(&["push", "origin", "HEAD:refs/heads/stable/v1"], true);
    g(&["push", "origin", ":refs/heads/stable/v1"], false);
    g(&["tag", "v0"], true);
    g(&["push", "origin", "v0"], false);
    g(&["tag", "-s", "v1", "-m", "signed release"], true);
    g(&["push", "origin", "v1"], true);
    g(&["push", "origin", "refs/tags/v1:refs/tags/v2"], false);
    g(&["push", "origin", ":refs/tags/v1"], false);
    let query = |revision: &str| CodeQuery {
        repo: repo.clone(),
        revision: revision.into(),
        ..Default::default()
    };
    assert!(!call!(c, &a, verify_signature, query("main")).verified);
    for revision in ["stable/v1", "refs/tags/v1"] {
        let verified = call!(c, &a, verify_signature, query(revision));
        assert!(verified.verified);
        assert_eq!(verified.signer, "alice");
        assert_eq!(verified.fingerprint, key.fingerprint);
    }
    g(&["reset", "--hard", "origin/main"], true);
    g(&["commit", "-S", "--allow-empty", "-m", "divergent"], true);
    g(
        &["push", "--force", "origin", "HEAD:refs/heads/stable/v1"],
        false,
    );
    call!(
        c,
        &a,
        set_ssh_key_expiry,
        DeployKey {
            id: key.id,
            expires: 1,
            ..Default::default()
        }
    );
    native_git(root, "", &["ls-remote", &ssh], false);
    assert!(!call!(c, &a, verify_signature, query("refs/tags/v1")).verified);
    g(&["push", "origin", "HEAD:refs/heads/stable/v2"], false);
}

#[tokio::test]
async fn merge_uses_checked_preview_and_base_owners() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    )
    .id;
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: repo.clone(),
            role: 3,
            login: "bob".into(),
            ..Default::default()
        }
    );
    let change = |branch: &str, expected: &str, contents: &str| FileChange {
        repo: repo.clone(),
        branch: branch.into(),
        expected: expected.into(),
        path: ".github/CODEOWNERS".into(),
        content: contents.as_bytes().to_vec(),
        message: "update ownership".into(),
        ..Default::default()
    };
    let base = call!(
        c,
        &a,
        commit_file,
        change("main", "", "* @alice\n/.github/ @bob\n")
    )
    .oid;
    call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/next".into(),
            target: base.clone(),
            ..Default::default()
        }
    );
    let head = call!(c, &a, commit_file, change("next", &base, "* @alice\n")).oid;
    let ci = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 1,
            service: true,
            ..Default::default()
        }
    );
    let rule = call!(
        c,
        &a,
        set_ref_rule,
        RefRule {
            repo: repo.clone(),
            pattern: "refs/heads/ma*".into(),
            codeowners: true,
            merge_checks: vec![format!("{}/test", ci.id)],
            ..Default::default()
        }
    );
    assert!(rule.require_mr);
    assert!(
        c.commit_file(req(&a, change("main", &base, "* @alice\n")))
            .await
            .is_err()
    );
    let mr = call!(
        c,
        &a,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            title: "Change".into(),
            base: "main".into(),
            head: "next".into(),
            ..Default::default()
        }
    );
    let key = ItemKey {
        repo: repo.clone(),
        number: mr.number,
    };
    let initial = call!(c, &a, merge_status, key.clone());
    assert_eq!(initial.owner_rules, 1);
    assert_eq!(initial.approved_owner_rules, 0);
    assert_eq!(initial.pending_owner_patterns, ["/.github/"]);
    assert!(!initial.invalid_codeowners);
    assert!(
        initial
            .reasons
            .contains(&"code owner approval required".to_string())
    );
    assert!(
        initial
            .reasons
            .contains(&"merge preview required".to_string())
    );
    call!(
        c,
        &b,
        review,
        Decision {
            repo: repo.clone(),
            number: mr.number,
            head: head.clone(),
            verdict: "approve".into(),
            ..Default::default()
        }
    );
    let approved = call!(c, &a, merge_status, key.clone());
    assert_eq!(approved.approved_owner_rules, 1);
    assert!(approved.pending_owner_patterns.is_empty());
    let preview = call!(c, &ci.token, merge_preview, key.clone()).oid;
    let content = call!(
        c,
        &ci.token,
        read_code,
        CodeQuery {
            repo: repo.clone(),
            revision: preview.clone(),
            action: "file".into(),
            path: ".github/CODEOWNERS".into(),
            ..Default::default()
        }
    );
    assert_eq!(content.data, b"* @alice\n");
    assert_eq!(call!(c, &a, merge_preview, key.clone()).oid, preview);
    let status = |oid: &str| Check {
        repo: repo.clone(),
        name: "test".into(),
        oid: oid.into(),
        status: "success".into(),
        run: 1,
        ..Default::default()
    };
    call!(c, &ci.token, report_check, status(&head));
    let reasons = call!(c, &a, merge_status, key.clone()).reasons;
    assert_eq!(reasons, vec![format!("check {}/test", ci.id)]);
    call!(c, &ci.token, report_check, status(&preview));
    assert!(call!(c, &a, merge_status, key.clone()).reasons.is_empty());
    let head = call!(c, &a, commit_file, change("next", &head, "* @bob\n")).oid;
    assert!(
        call!(c, &a, merge_status, key.clone())
            .reasons
            .contains(&"merge preview required".to_string())
    );
    let final_oid = call!(c, &ci.token, merge_preview, key.clone()).oid;
    assert_ne!(preview, final_oid);
    call!(c, &ci.token, report_check, status(&final_oid));
    call!(
        c,
        &b,
        review,
        Decision {
            repo: repo.clone(),
            number: mr.number,
            head: head.clone(),
            verdict: "approve".into(),
            ..Default::default()
        }
    );
    let mut spec = MergeSpec {
        repo,
        number: mr.number,
        head,
        base,
        squash: true,
    };
    assert!(c.merge(req(&a, spec.clone())).await.is_err());
    spec.squash = false;
    assert_eq!(call!(c, &a, merge, spec).merged_oid, final_oid);
}

#[tokio::test]
async fn org_defaults_and_nested_grants() {
    let tmp = tempfile::tempdir().unwrap();
    let (_server, mut c) = start(tmp.path()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let org = call!(
        c,
        &a,
        create_organization,
        Org {
            name: "teamwork".into(),
            ..Default::default()
        }
    );
    let repo = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            owner: org.name.clone(),
            name: "app".into(),
            ..Default::default()
        }
    );
    let target = Repo {
        repo: repo.id.clone(),
    };
    let role = |role| OrgDefault {
        org: org.name.clone(),
        role,
    };
    call!(c, &a, set_org_default, role(1));
    assert!(c.get_repository(req(&b, target.clone())).await.is_err());
    let member = |login: &str, team: &str| Member {
        org: org.name.clone(),
        login: login.into(),
        team: team.into(),
        role: "member".into(),
    };
    call!(c, &a, set_member, member("bob", ""));
    assert_eq!(call!(c, &b, get_repository, target.clone()).role, 1);
    assert!(c.set_org_default(req(&b, role(5))).await.is_err());
    for team in ["company", "platform", "dev"] {
        call!(
            c,
            &a,
            set_team_member,
            member(if team == "dev" { "bob" } else { "alice" }, team)
        );
    }
    let link = |parent: &str, child: &str| TeamParent {
        org: org.name.clone(),
        parent: parent.into(),
        child: child.into(),
        remove: false,
    };
    let edge = link("company", "platform");
    call!(c, &a, set_team_parent, edge.clone());
    assert!(
        c.set_team_parent(req(&b, link("platform", "dev")))
            .await
            .is_err()
    );
    call!(c, &a, set_team_parent, link("platform", "dev"));
    assert_eq!(
        c.set_team_parent(req(&a, link("dev", "company")))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    let config = call!(c, &b, get_org_policy, org.clone());
    assert_eq!(config.parents.len(), 2);
    assert_eq!(config.role, 1);
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: repo.id.clone(),
            team: "company".into(),
            role: 3,
            ..Default::default()
        }
    );
    call!(
        c,
        &a,
        set_ref_rule,
        RefRule {
            repo: repo.id.clone(),
            pattern: "refs/heads/main".into(),
            push_allow: vec!["team/company".into()],
            ..Default::default()
        }
    );
    let access = call!(c, &b, get_repository, target.clone());
    assert_eq!(access.role, 3);
    assert!(access.sources.contains(&"team/company".to_string()));
    let token = call!(
        c,
        &b,
        mint_token,
        TokenSpec {
            repo: repo.id.clone(),
            role: 3,
            ..Default::default()
        }
    );
    let change = FileChange {
        repo: repo.id.clone(),
        branch: "main".into(),
        path: "test".into(),
        message: "from child team".into(),
        ..Default::default()
    };
    call!(c, &token.token, commit_file, change);
    call!(
        c,
        &a,
        set_team_parent,
        TeamParent {
            remove: true,
            ..edge
        }
    );
    assert_eq!(
        call!(c, &token.token, get_repository, target.clone()).role,
        1
    );
    call!(
        c,
        &a,
        set_member,
        Member {
            role: "remove".into(),
            ..member("bob", "")
        }
    );
    assert!(c.get_repository(req(&token.token, target)).await.is_err());
    assert!(c.get_org_policy(req(&b, org)).await.is_err());
}
