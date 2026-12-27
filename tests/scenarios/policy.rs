// [INPUT]: 真实 Git、临时 Ed25519 个人及部署密钥和两个账号
// [OUTPUT]: 组织与团队授权、部署密钥和服务令牌轮换、保护规则、签名、CODEOWNERS 与合并检查的端到端回归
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
    let scoped_repository_writer = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["repository:write".into()],
            ..Default::default()
        }
    )
    .token;
    let forked = call!(
        c,
        &scoped_repository_writer,
        fork_repository,
        ForkSpec {
            repo: repo.repo.clone(),
            name: "service-fork".into(),
            ..Default::default()
        }
    );
    assert_eq!(forked.owner, "alice");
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
    let scoped_read = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.repo.clone(),
            role: 5,
            scopes: vec!["repository:read".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(
        call!(c, &scoped_read, list_deploy_keys, repo.clone())
            .keys
            .len(),
        1
    );
    let scoped_write = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.repo.clone(),
            role: 5,
            scopes: vec!["repository:write".into()],
            ..Default::default()
        }
    )
    .token;
    let scoped_dir = tempfile::tempdir().unwrap();
    let scoped_key = call!(
        c,
        &scoped_write,
        add_deploy_key,
        DeployKey {
            repo: repo.repo.clone(),
            public_key: keypair(scoped_dir.path()),
            title: "scoped".into(),
            ..Default::default()
        }
    );
    call!(c, &scoped_write, delete_deploy_key, scoped_key);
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

#[tokio::test]
async fn service_token_rotation_rebinds_required_checks() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = upkeep::create(&mut c, &a, "demo").await;
    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &a, set_collaborator, grant(5));
    let g = |args: &[&str]| git(root, &server.1, &a, args, true);
    g(&[
        "clone",
        &format!("opengit://{}/alice/demo", server.1),
        "src",
    ]);
    fs::write(root.join("src/feature"), "new").unwrap();
    g(&["-C", "src", "add", "feature"]);
    g(&["-C", "src", "commit", "-m", "feature"]);
    g(&["-C", "src", "push", "origin", "HEAD:refs/heads/topic"]);
    let mr = call!(
        c,
        &a,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            title: "feature".into(),
            base: "main".into(),
            head: "topic".into(),
            ..Default::default()
        }
    );
    let key = ItemKey {
        repo: repo.clone(),
        number: mr.number,
    };
    let head = call!(c, &a, merge_status, key.clone()).head;
    let preview = call!(c, &a, merge_preview, key.clone()).oid;
    let spec = TokenSpec {
        repo: repo.clone(),
        service: true,
        name: "ci".into(),
        role: 1,
        scopes: vec!["checks:write".into()],
        ..Default::default()
    };
    let ci = call!(c, &b, mint_token, spec.clone());
    let other = call!(c, &b, mint_token, spec.clone());
    let unrelated = format!("{}/lint", other.id);
    let before = call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: repo.clone(),
            checks: vec![format!("{}/build", ci.id), unrelated.clone()],
            protect_tags: true,
            ..Default::default()
        }
    );
    for pattern in ["refs/heads/main", "refs/heads/stable/*"] {
        call!(
            c,
            &a,
            set_ref_rule,
            RefRule {
                repo: repo.clone(),
                pattern: pattern.into(),
                checks: vec![format!("{}/test", ci.id)],
                merge_checks: vec![format!("{}/preview", ci.id)],
                deny_force: true,
                ..Default::default()
            }
        );
    }
    let check = |name: &str, oid: &str| Check {
        repo: repo.clone(),
        oid: oid.into(),
        name: name.into(),
        run: 1,
        status: "success".into(),
        ..Default::default()
    };
    let checks = [
        check("build", &head),
        check("test", &head),
        check("preview", &preview),
    ];
    for check in &checks {
        call!(c, &ci.token, report_check, check.clone());
        call!(c, &other.token, report_check, check.clone());
    }
    call!(c, &other.token, report_check, check("lint", &head));
    assert!(call!(c, &a, merge_status, key.clone()).reasons.is_empty());
    let pending = call!(
        c,
        &b,
        prepare_service_token_rotation,
        ServiceTokenRequest {
            id: ci.id.clone(),
            ttl: 3600,
        }
    );
    assert_eq!(
        c.report_check(req(&pending.token, checks[0].clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Unauthenticated
    );
    let ticket = pending.rotation.unwrap();
    let mut forged = ticket.clone();
    forged.id.clone_from(&other.id);
    assert!(c.rotate_service_token(req(&b, forged)).await.is_err());
    assert!(
        c.rotate_service_token(req(&a, ticket.clone()))
            .await
            .is_err()
    );
    call!(c, &a, set_collaborator, grant(1));
    assert_eq!(
        c.rotate_service_token(req(&b, ticket.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    call!(c, &a, set_collaborator, grant(5));
    let rotate = || {
        Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(root)
            .env("OPENGIT_CONFIG_DIR", root.join("config"))
            .env("OPENGIT_TOKEN", &b)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_PLAINTEXT", "1")
            .args([
                "auth", "token", "rotate", &ci.id, "-o", "next", "--yes", "--json",
            ])
            .output()
            .unwrap()
    };
    let output = root.join("next");
    fs::write(&output, "keep").unwrap();
    assert!(!rotate().status.success());
    assert_eq!(fs::read_to_string(&output).unwrap(), "keep");
    assert!(call!(c, &a, merge_status, key.clone()).reasons.is_empty());
    fs::remove_file(&output).unwrap();
    // 另一仓库的未决写入在撤销旧凭据时触发失败，验证已写入的策略也回滚。
    let journal = root.join("data/pending/another");
    fs::write(
        &journal,
        r#"{"uid":"test","actor":"bob","merge":0,"changes":[]}"#,
    )
    .unwrap();
    let aborted = rotate();
    assert!(!aborted.status.success());
    let error = String::from_utf8_lossy(&aborted.stderr);
    let unused = fs::read_to_string(&output).unwrap();
    assert!(error.contains("og auth token list") && error.contains(&ci.id));
    assert!(!error.contains(unused.trim()));
    assert!(
        c.report_check(req(unused.trim(), checks[0].clone()))
            .await
            .is_err()
    );
    assert!(call!(c, &a, merge_status, key.clone()).reasons.is_empty());
    fs::remove_file(&journal).unwrap();
    fs::remove_file(&output).unwrap();
    let result = rotate();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let next = fs::read_to_string(&output).unwrap();
    let next = next.trim();
    assert_eq!(
        fs::metadata(&output).unwrap().permissions().mode() & 0o077,
        0
    );
    for data in [&result.stdout, &result.stderr] {
        assert!(!String::from_utf8_lossy(data).contains(next));
    }
    let value: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    let id = value["id"].as_str().unwrap();
    assert_ne!(id, ci.id);
    assert!(c.rotate_service_token(req(&b, ticket)).await.is_err());
    let tokens = call!(c, &b, list_tokens, Empty {}).tokens;
    assert!(!tokens.iter().any(|t| t.id == ci.id || t.id == pending.id));
    let new = tokens.iter().find(|t| t.id == id).unwrap();
    assert!(new.service && new.role == spec.role && new.name == spec.name);
    assert_eq!(new.repo, repo);
    assert_eq!(new.scopes, spec.scopes);
    let query = Repo { repo: repo.clone() };
    let updated = call!(c, &a, get_repository, query.clone());
    assert_eq!(updated.version, before.version + 1);
    let rules = updated.rules.unwrap();
    assert!(rules.protect_tags);
    assert_eq!(rules.checks, [format!("{id}/build"), unrelated]);
    let bindings = call!(c, &a, list_ref_rules, query).rules;
    assert_eq!(bindings.len(), 2);
    for rule in bindings {
        assert!(rule.deny_force);
        assert_eq!(rule.checks, [format!("{id}/test")]);
        assert_eq!(rule.merge_checks, [format!("{id}/preview")]);
    }
    let reasons = call!(c, &a, merge_status, key.clone()).reasons;
    assert_eq!(reasons.len(), 3);
    for check in checks {
        assert!(reasons.contains(&format!("check {id}/{}", check.name)));
        assert_eq!(
            c.report_check(req(&ci.token, check.clone()))
                .await
                .unwrap_err()
                .code(),
            Code::Unauthenticated
        );
        call!(c, next, report_check, check);
    }
    assert!(call!(c, &a, merge_status, key).reasons.is_empty());
    let audit = call!(
        c,
        &a,
        audit,
        EventQuery {
            limit: 200,
            ..Default::default()
        }
    );
    assert!(
        audit
            .events
            .iter()
            .any(|e| e.action == "token.rotated" && e.detail == format!("{} -> {id}", ci.id))
    );
    assert!(!audit.events.iter().any(|e| e.detail.contains(next)));
}
