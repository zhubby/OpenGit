// [INPUT]: 两个私有仓库、同实例备份、真实服务和离线维护命令
// [OUTPUT]: 单仓恢复、Issue 附件校验和回收、授权隔离、关联保护、评审编号、恢复后回执与幂等重试、损坏拒绝与中断恢复回归
// [POS]: 只用自建数据目录和回环服务
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

fn offline(root: &Path, args: &[&str], want: bool) -> String {
    let out = Command::new(SERVER)
        .env("OPENGIT_DATA", root)
        .args(args)
        .output()
        .unwrap();
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(out.status.success(), want, "{args:?} {text}");
    text
}

async fn create(c: &mut Client, token: &str, name: &str) -> String {
    call!(
        c,
        token,
        create_repository,
        NewRepo {
            name: name.into(),
            readme: true,
            ..Default::default()
        }
    )
    .id
}

async fn issue(c: &mut Client, token: &str, repo: &str, title: &str) -> ItemKey {
    let item = call!(
        c,
        token,
        create_issue,
        NewItem {
            repo: repo.into(),
            title: title.into(),
            ..Default::default()
        }
    );
    ItemKey {
        repo: repo.into(),
        number: item.number,
    }
}

#[tokio::test]
async fn repository_point_in_time() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    let backup = dir.path().join("backup");
    let path = backup.to_str().unwrap();
    let (server, mut c, urls) = launch(&root, true).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = create(&mut c, &a, "demo").await;
    let other = create(&mut c, &a, "other").await;
    let access = Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role: 3,
        ..Default::default()
    };
    call!(c, &a, set_collaborator, access.clone());
    let first = issue(&mut c, &a, &repo, "before").await;
    let attachment = call!(
        c,
        &a,
        upload_issue_attachment,
        tokio_stream::iter([
            IssueAttachmentChunk {
                meta: Some(IssueAttachmentUpload {
                    repo: repo.clone(),
                    name: "issue.txt".into(),
                    size: 5,
                    ..Default::default()
                }),
                data: vec![],
            },
            IssueAttachmentChunk {
                meta: None,
                data: b"issue".to_vec()
            },
        ])
    );
    call!(
        c,
        &a,
        bind_issue_attachments,
        IssueAttachmentBinding {
            repo: repo.clone(),
            number: first.number,
            ids: vec![attachment.id.clone()],
            ..Default::default()
        }
    );
    let imported = call!(c, &a, import_history, history::batch(&repo));
    forum::seed(&mut c, &a, &repo).await;
    let wiki = WikiEdit {
        repo: repo.clone(),
        path: "guide".into(),
        title: "Guide".into(),
        body: "old".into(),
        ..Default::default()
    };
    call!(c, &a, put_wiki_page, wiki.clone());
    let release = call!(
        c,
        &a,
        create_release,
        Release {
            repo: repo.clone(),
            tag: "v1".into(),
            draft: true,
            ..Default::default()
        }
    );
    let asset = call!(
        c,
        &a,
        upload,
        tokio_stream::iter([
            Chunk {
                meta: Some(Asset {
                    repo: repo.clone(),
                    tag: "v1".into(),
                    name: "data".into(),
                    size: 4,
                    ..Default::default()
                }),
                data: vec![]
            },
            Chunk {
                meta: None,
                data: b"blob".to_vec()
            }
        ])
    );
    let release = call!(
        c,
        &a,
        update_release,
        Release {
            draft: false,
            ..release
        }
    );
    let oid = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let object = format!("objects/{oid}");
    assert_eq!(
        super::lfs::request(&urls[0], "alice", &a, "PUT", &object, b"abc"),
        200
    );
    drop(c);
    drop(server);
    offline(&root, &["backup", path], true);
    let (server, mut c) = start(&root).await;
    call!(c, &a, set_collaborator, Grant { role: 0, ..access });
    call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "main".into(),
            expected: release.oid.clone(),
            message: "later".into(),
            path: "after".into(),
            content: b"edit".to_vec(),
            ..Default::default()
        }
    );
    call!(
        c,
        &a,
        update_item,
        EditItem {
            repo: repo.clone(),
            number: first.number,
            version: 1,
            title: Some("after".into()),
            ..Default::default()
        }
    );
    call!(
        c,
        &a,
        put_wiki_page,
        WikiEdit {
            body: "new".into(),
            version: 1,
            ..wiki
        }
    );
    let later = issue(&mut c, &a, &repo, "after backup").await;
    let peer = issue(&mut c, &a, &other, "untouched").await;
    let relation = IssueRelation {
        repo: repo.clone(),
        number: later.number,
        target: other.clone(),
        other: peer.number,
        relation: "related".into(),
        ..Default::default()
    };
    call!(c, &a, set_relation, relation.clone());
    let apply = ["restore-repo", path, "alice/demo", "--replace"];
    assert!(offline(&root, &apply, false).contains("instance locked"));
    drop(c);
    drop(server);
    assert!(offline(&root, &apply, false).contains("linked"));
    let (server, mut c) = start(&root).await;
    assert_eq!(call!(c, &a, get_item, first.clone()).title, "after");
    call!(
        c,
        &a,
        set_relation,
        IssueRelation {
            remove: true,
            ..relation.clone()
        }
    );
    call!(
        c,
        &a,
        set_relation,
        IssueRelation {
            number: first.number,
            ..relation
        }
    );
    drop(c);
    drop(server);
    assert!(offline(&root, &apply[..3], true).contains("--replace"));
    let (server, mut c) = start(&root).await;
    assert_eq!(call!(c, &a, get_item, first.clone()).title, "after");
    drop(c);
    drop(server);
    let broken = backup.join("blobs").join(&asset.id);
    fs::write(&broken, b"bad").unwrap();
    assert!(offline(&root, &apply, false).contains("manifest"));
    fs::write(&broken, b"blob").unwrap();
    let broken = backup.join("blobs").join(&attachment.id);
    fs::write(&broken, b"wrong").unwrap();
    assert!(offline(&root, &apply, false).contains("manifest"));
    fs::write(&broken, b"issue").unwrap();
    fs::remove_file(root.join("blobs").join(&attachment.id)).unwrap();
    fs::remove_file(root.join("blobs").join(&asset.id)).unwrap();
    fs::remove_dir_all(backup.join("repos").join(&other)).unwrap();
    fs::remove_dir_all(root.join("repos").join(&repo)).unwrap();
    offline(&root, &apply, true);
    offline(&root, &["verify"], true);
    offline(&root, &["gc"], true);
    let (server, mut c, urls) = launch(&root, true).await;
    assert_eq!(call!(c, &a, get_item, first.clone()).title, "before");
    let attachments = call!(c, &a, list_issue_attachments, first.clone());
    assert_eq!(attachments.attachments.len(), 1);
    assert_eq!(attachments.attachments[0].id, attachment.id);
    let mut stream = call!(
        c,
        &a,
        download_issue_attachment,
        IssueAttachmentKey {
            repo: repo.clone(),
            id: attachment.id,
        }
    );
    assert_eq!(stream.message().await.unwrap().unwrap().data, b"issue");
    assert!(stream.message().await.unwrap().is_none());
    let replay = call!(c, &a, import_history, history::batch(&repo));
    assert_eq!(replay.mappings, imported.mappings);
    assert_eq!((replay.imported, replay.skipped), (0, 4));
    forum::check(&mut c, &a, &repo).await;
    assert_eq!(call!(c, &a, get_item, peer.clone()).title, "untouched");
    assert!(c.get_item(req(&a, later.clone())).await.is_err());
    assert!(issue(&mut c, &a, &repo, "new").await.number > later.number);
    assert!(c.get_item(req(&b, first)).await.is_err());
    assert_eq!(call!(c, &a, list_relations, peer).relations.len(), 1);
    assert_eq!(
        call!(
            c,
            &a,
            get_wiki_page,
            WikiKey {
                repo: repo.clone(),
                path: "guide".into(),
                ..Default::default()
            }
        )
        .body,
        "old"
    );
    let mut data = call!(
        c,
        &a,
        download,
        AssetKey {
            repo: repo.clone(),
            tag: "v1".into(),
            name: "data".into()
        }
    );
    assert_eq!(data.message().await.unwrap().unwrap().data, b"blob");
    assert_eq!(
        super::lfs::request(&urls[0], "alice", &a, "GET", &object, b""),
        200
    );
    let url = format!("opengit://{}/alice/demo", server.1);
    let head = git(
        dir.path(),
        &server.1,
        &a,
        &["ls-remote", &url, "main"],
        true,
    );
    assert_eq!(head.split_whitespace().next().unwrap(), release.oid);
    assert!(
        call!(
            c,
            &a,
            list_events,
            EventQuery {
                repo,
                ..Default::default()
            }
        )
        .events
        .iter()
        .any(|e| e.action == "repository.recovered")
    );
    let peer_repo = call!(
        c,
        &a,
        get_repository,
        Repo {
            repo: other.clone()
        }
    );
    call!(
        c,
        &a,
        update_repository,
        RepoPatch {
            repo: other.clone(),
            version: peer_repo.version,
            quota: Some(1),
            ..Default::default()
        }
    );
    let upload = tokio_stream::iter([IssueAttachmentChunk {
        meta: Some(IssueAttachmentUpload {
            repo: other,
            name: "excess.txt".into(),
            size: 2,
            ..Default::default()
        }),
        data: vec![],
    }]);
    assert_eq!(
        c.upload_issue_attachment(req(&a, upload))
            .await
            .unwrap_err()
            .code(),
        Code::ResourceExhausted
    );
}

#[tokio::test]
async fn approvals_and_board() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    let backup = dir.path().join("backup");
    let path = backup.to_str().unwrap();
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = create(&mut c, &a, "demo").await;
    call!(
        c,
        &a,
        set_collaborator,
        Grant {
            repo: repo.clone(),
            login: "bob".into(),
            role: 3,
            ..Default::default()
        }
    );
    let branch = call!(
        c,
        &a,
        change_ref,
        RefChange {
            repo: repo.clone(),
            name: "refs/heads/feature".into(),
            target: "main".into(),
            ..Default::default()
        }
    );
    let patch = call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "feature".into(),
            path: "f".into(),
            expected: branch.oid,
            message: "patch".into(),
            content: b"data".to_vec(),
            ..Default::default()
        }
    );
    let mr = call!(
        c,
        &a,
        create_merge_request,
        NewItem {
            repo: repo.clone(),
            head: "feature".into(),
            base: "main".into(),
            title: "restore".into(),
            ..Default::default()
        }
    );
    let key = ItemKey {
        repo: repo.clone(),
        number: mr.number,
    };
    let decision = Decision {
        repo: repo.clone(),
        number: mr.number,
        head: patch.oid,
        verdict: "approve".into(),
        ..Default::default()
    };
    call!(c, &b, review, decision.clone());
    assert_eq!(call!(c, &a, merge_status, key.clone()).approvals, 1);
    drop(c);
    drop(server);
    offline(&root, &["backup", path], true);
    let (server, mut c) = start(&root).await;
    let board = call!(
        c,
        &a,
        create_project,
        NewProject {
            name: "plan".into(),
            ..Default::default()
        }
    );
    let entry = call!(
        c,
        &a,
        add_project_item,
        ProjectItemInput {
            project: board.id.clone(),
            repo: repo.clone(),
            number: mr.number,
            column: 1,
            note: "after snapshot".into(),
            ..Default::default()
        }
    );
    call!(
        c,
        &a,
        set_rules,
        Rules {
            repo: repo.clone(),
            approvals: 1,
            ..Default::default()
        }
    );
    call!(
        c,
        &b,
        review,
        Decision {
            verdict: "changes".into(),
            ..decision.clone()
        }
    );
    drop(c);
    drop(server);
    let apply = ["restore-repo", path, &repo, "--replace"];
    offline(&root, &apply, true);
    offline(&root, &apply, true);
    let (_server, mut c) = start(&root).await;
    let cards = call!(
        c,
        &a,
        list_project_items,
        ProjectItemsQuery {
            project: board.id,
            ..Default::default()
        }
    );
    assert_eq!(cards.items, vec![entry]);
    let history = call!(c, &a, list_reviews, key.clone());
    assert_eq!(history.reviews.len(), 1);
    assert_eq!(history.reviews[0].verdict, "approve");
    let status = call!(c, &a, merge_status, key.clone());
    assert_eq!(status.approvals, 0);
    assert!(
        status
            .reasons
            .iter()
            .any(|s| s.contains("approval required"))
    );
    call!(c, &b, review, decision);
    assert_eq!(call!(c, &a, merge_status, key).approvals, 1);
}

#[tokio::test]
async fn interrupted_switch() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    let repo = create(&mut c, &a, "demo").await;
    drop(c);
    drop(server);
    let tree = root.join("repos").join(&repo);
    let uid = "a".repeat(32);
    let pending = root.join("restore-repo.pending");
    let intent = serde_json::json!({"uid":uid,"repo":repo,"assets":[]}).to_string();
    for phase in [0, 1, 2] {
        for sub in ["old/repos", "old/blobs", "repos", "blobs"] {
            fs::create_dir_all(pending.join(sub)).unwrap();
        }
        fs::write(pending.join("intent.json"), &intent).unwrap();
        fs::create_dir(pending.join("repos").join(&repo)).unwrap();
        if phase > 0 {
            fs::rename(&tree, pending.join("old/repos").join(&repo)).unwrap();
        }
        if phase > 1 {
            fs::rename(pending.join("repos").join(&repo), &tree).unwrap();
        }
        offline(&root, &["verify"], true);
        assert!(!pending.exists());
        assert!(tree.join("HEAD").is_file());
    }
    if root.join("meta.db").is_file() {
        // 事务已提交且清理中断。启动须保留当前仓库。
        for sub in ["old/repos", "old/blobs", "repos", "blobs"] {
            fs::create_dir_all(pending.join(sub)).unwrap();
        }
        fs::write(pending.join("intent.json"), &intent).unwrap();
        fs::create_dir(pending.join("old/repos").join(&repo)).unwrap();
        let db = rusqlite::Connection::open(root.join("meta.db")).unwrap();
        db.execute(
            "INSERT INTO settings VALUES(?,'done')",
            [format!("restore/{uid}")],
        )
        .unwrap();
        drop(db);
        let (server, mut c) = start(&root).await;
        call!(c, &a, get_repository, Repo { repo });
        assert!(!pending.exists());
        assert!(tree.join("HEAD").is_file());
        drop(server);
        offline(&root, &["verify"], true);
    }
}

#[tokio::test]
async fn replay_after_restore() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let backup = tmp.path().join("snapshot");
    let path = backup.to_str().unwrap();
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    let repo = create(&mut c, &a, "demo").await;
    let request = || {
        let mut q = req(
            &a,
            NewItem {
                repo: repo.clone(),
                title: "once".into(),
                ..Default::default()
            },
        );
        q.metadata_mut()
            .insert("idempotency-key", "once".parse().unwrap());
        q
    };
    let first = c.create_issue(request()).await.unwrap().into_inner();
    assert_eq!(
        c.create_issue(request()).await.unwrap().into_inner().number,
        first.number
    );
    drop(server);
    offline(&root, &["backup", path], true);
    offline(&root, &["restore-repo", path, &repo, "--replace"], true);
    let (_server, mut c) = start(&root).await;
    assert_eq!(
        c.create_issue(request()).await.unwrap_err().code(),
        Code::Aborted
    );
    assert_eq!(
        c.get_operation_receipt(req(
            &a,
            OperationReceiptQuery {
                method: "create_issue".into(),
                key: "once".into(),
            }
        ))
        .await
        .unwrap_err()
        .code(),
        Code::Aborted
    );
    assert_eq!(
        issue(&mut c, &a, &repo, "next").await.number,
        first.number + 1
    );
}

#[tokio::test]
async fn review_ids_survive_multiple_restores() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().join("data");
    let older = d.path().join("older");
    let newer = d.path().join("newer");
    let older = older.to_str().unwrap();
    let newer = newer.to_str().unwrap();
    let (server, mut c) = start(&root).await;
    let token = activate(&mut c).await;
    let a = create(&mut c, &token, "a").await;
    let b = create(&mut c, &token, "b").await;
    drop(server);
    offline(&root, &["backup", older], true);
    let (server, mut c) = start(&root).await;
    let first = call!(c, &token, import_history, history::batch(&a));
    drop(server);
    offline(&root, &["backup", newer], true);
    offline(&root, &["restore-repo", older, &a, "--replace"], true);
    let (server, mut c) = start(&root).await;
    let second = call!(c, &token, import_history, history::batch(&b));
    drop(server);
    offline(&root, &["restore-repo", newer, &a, "--replace"], true);
    assert_ne!(first.mappings[3].local_id, second.mappings[3].local_id);
    let (_server, mut c) = start(&root).await;
    for (repo, batch) in [(&a, first), (&b, second)] {
        let replay = call!(c, &token, import_history, history::batch(repo));
        assert_eq!(batch.mappings, replay.mappings);
    }
}
