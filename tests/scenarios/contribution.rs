// [INPUT]: 独立进程、私有上游与派生仓库、两个用户和真实 og
// [OUTPUT]: 跨仓回执与快照发布、并发冲突、审批失效、撤权和线性变基的验证
// [POS]: 两个引擎复用同一测试，直接核对 Git 提交图和文件
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[tokio::test]
async fn refresh_and_rebase() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(root).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let r = call!(
        c,
        &a,
        create_repository,
        NewRepo {
            name: "origin".into(),
            readme: true,
            ..Default::default()
        }
    );
    let grant = |role| Grant {
        repo: r.id.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &a, set_collaborator, grant(1));
    let fork = call!(
        c,
        &b,
        fork_repository,
        ForkSpec {
            repo: r.id.clone(),
            ..Default::default()
        }
    );
    let dir = root.join("repos").join(&r.id);
    let origin = |args: &[&str]| git(&dir, "", "", args, true);
    let base = origin(&["rev-parse", "HEAD"]);
    let change = |repo: &str, path: &str, expected: &str| FileChange {
        repo: repo.into(),
        branch: "main".into(),
        expected: expected.into(),
        path: path.into(),
        message: path.into(),
        content: path.as_bytes().to_vec(),
        ..Default::default()
    };
    let one = call!(c, &b, commit_file, change(&fork.id, "one", &base)).oid;
    let create = || {
        let mut request = req(
            &b,
            CrossSpec {
                source: fork.id.clone(),
                item: Some(NewItem {
                    repo: r.id.clone(),
                    title: "contribute".into(),
                    head: "main".into(),
                    base: "main".into(),
                    ..Default::default()
                }),
            },
        );
        request
            .metadata_mut()
            .insert("idempotency-key", "cross".parse().unwrap());
        request
    };
    let mr = c.cross_merge(create()).await.unwrap().into_inner();
    assert_eq!(c.cross_merge(create()).await.unwrap().into_inner(), mr);
    let receipt = || {
        req(
            &b,
            OperationReceiptQuery {
                method: "cross_merge".into(),
                key: "cross".into(),
            },
        )
    };
    assert_eq!(
        c.get_operation_receipt(receipt())
            .await
            .unwrap()
            .into_inner()
            .result,
        prost::Message::encode_to_vec(&mr)
    );
    let key = ItemKey {
        repo: r.id.clone(),
        number: mr.number,
    };
    let approve = |head: &str| Decision {
        repo: r.id.clone(),
        number: mr.number,
        head: head.into(),
        verdict: "approve".into(),
        ..Default::default()
    };
    call!(c, &a, review, approve(&one));
    let two = call!(c, &b, commit_file, change(&fork.id, "two", &one)).oid;
    let current = call!(c, &a, merge_status, key.clone());
    assert_eq!(current.head, one);
    assert_eq!(current.approvals, 1);
    let update = |head: &str, version| CrossUpdate {
        repo: r.id.clone(),
        number: mr.number,
        head: head.into(),
        version,
    };
    assert_eq!(
        c.refresh_cross_merge(req(&a, update(&two, 1)))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    assert_eq!(
        c.refresh_cross_merge(req(&b, update(&one, 1)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    call!(c, &a, set_collaborator, grant(0));
    assert_eq!(
        c.get_operation_receipt(receipt()).await.unwrap_err().code(),
        Code::NotFound
    );
    assert_eq!(
        c.cross_merge(create()).await.unwrap_err().code(),
        Code::NotFound
    );
    assert!(
        c.refresh_cross_merge(req(&b, update(&two, 1)))
            .await
            .is_err()
    );
    call!(c, &a, set_collaborator, grant(1));
    let output = Command::new(env!("CARGO_BIN_EXE_og"))
        .current_dir(root)
        .env_clear()
        .env("HOME", root)
        .env("OPENGIT_HOST", &server.1)
        .env("OPENGIT_PLAINTEXT", "1")
        .env("OPENGIT_TOKEN", &b)
        .args([
            "-R",
            "alice/origin",
            "mr",
            "refresh",
            "1",
            "--version",
            "1",
            "--head",
            &two,
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        c.refresh_cross_merge(req(&b, update(&two, 1)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    call!(c, &b, refresh_cross_merge, update(&two, 2));
    let versions = call!(c, &a, list_merge_versions, key.clone()).versions;
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].head, one);
    assert_eq!(versions[1].head, two);
    assert_eq!(call!(c, &a, merge_status, key.clone()).approvals, 0);
    let upstream = call!(c, &a, commit_file, change(&r.id, "upstream", &base)).oid;
    call!(c, &a, review, approve(&two));
    let plan = |method: &str| MergePlan {
        spec: Some(MergeSpec {
            repo: r.id.clone(),
            number: mr.number,
            head: two.clone(),
            base: upstream.clone(),
            squash: false,
        }),
        method: method.into(),
        enqueue: false,
    };
    assert!(c.merge_with(req(&a, plan("ff"))).await.is_err());
    assert_eq!(origin(&["rev-parse", "HEAD"]), upstream);
    let merged = call!(c, &a, merge_with, plan("rebase"));
    assert_ne!(merged.merged_oid, two);
    assert_eq!(origin(&["rev-parse", "HEAD~2"]), upstream);
    assert_eq!(origin(&["log", "-2", "--format=%s"]), "two\none");
    for path in ["one", "two", "upstream"] {
        assert_eq!(origin(&["show", &format!("HEAD:{path}")]), path);
    }
    assert_eq!(
        git(
            &root.join("repos").join(&fork.id),
            "",
            "",
            &["rev-parse", "HEAD"],
            true
        ),
        two
    );
    assert!(
        c.refresh_cross_merge(req(&b, update(&two, 3)))
            .await
            .is_err()
    );
    call!(c, &a, verify_repository, Repo { repo: r.id });
}
