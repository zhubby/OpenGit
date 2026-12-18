// [INPUT]: 真实服务进程、管理员与受限令牌、在线写入和独立备份目录
// [OUTPUT]: 备份权限、冻结后写入与撤权、路径边界、并发发布的标签一致性与换机恢复回读
// [POS]: 仅在临时目录内执行，可同库或跨 SQLite 和 PostgreSQL 验证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::os::unix::fs::{PermissionsExt, symlink};
use tokio::time::{Duration, timeout};

fn request(name: &str) -> BackupRequest {
    BackupRequest { name: name.into() }
}

async fn reject(c: &mut Client, a: &str, name: &str, code: Code) {
    assert_eq!(
        c.create_backup(req(a, request(name)))
            .await
            .unwrap_err()
            .code(),
        code
    );
}

#[tokio::test]
async fn backup_guardrails() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let dir = tmp.path().join("backup");
    let (server, mut c) = start(&root).await;
    let a = activate(&mut c).await;
    reject(&mut c, &a, "off", Code::FailedPrecondition).await;
    drop(server);
    let alias = tmp.path().join("alias");
    symlink(root.join("tmp"), &alias).unwrap();
    let (server, mut c, _) = launch_configured(&root, false, 0, 0, Some(&alias)).await;
    reject(&mut c, &a, "inside", Code::FailedPrecondition).await;
    drop(server);
    fs::create_dir(&dir).unwrap();
    let (_server, mut c, _) = launch_configured(&root, false, 0, 0, Some(&dir)).await;
    let repo = upkeep::create(&mut c, &a, "sample").await;
    let b = invite(&mut c, &a).await;
    let token = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            name: "restricted".into(),
            role: 5,
            ttl: 3600,
            ..Default::default()
        }
    );
    for key in [&b, &token.token] {
        reject(&mut c, key, "test", Code::PermissionDenied).await;
    }
    for key in ["../escape", "/absolute", "sub/dir", "", ".", "a..b"] {
        reject(&mut c, &a, key, Code::InvalidArgument).await;
    }
    let broken = dir.join("broken");
    symlink(tmp.path().join("missing"), &broken).unwrap();
    reject(&mut c, &a, "broken", Code::AlreadyExists).await;
    assert!(broken.is_symlink());
    let pending = root.join("pending").join(&repo);
    fs::write(&pending, b"unresolved").unwrap();
    reject(&mut c, &a, "test", Code::FailedPrecondition).await;
    fs::remove_file(pending).unwrap();
    let (tx, rx) = tokio::sync::mpsc::channel(1);
    tx.send(Frame {
        repo,
        push: true,
        ..Default::default()
    })
    .await
    .unwrap();
    let mut stream = call!(c, &a, git, tokio_stream::wrappers::ReceiverStream::new(rx));
    assert!(stream.message().await.unwrap().unwrap().ready);
    reject(&mut c, &a, "test", Code::FailedPrecondition).await;
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
}

fn release(repo: &str, tag: &str) -> Release {
    Release {
        repo: repo.into(),
        tag: tag.into(),
        target: "main".into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn online_snapshot() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let dir = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    fs::create_dir(&dir).unwrap();
    let (server, mut c, _) = launch_configured(&root, false, 0, 0, Some(&dir)).await;
    let a = activate(&mut c).await;
    let repo = upkeep::create(&mut c, &a, "demo").await;
    let before = call!(c, &a, create_release, release(&repo, "before"));
    let cli = upkeep::og(tmp.path(), &server, &a, &["backup", "Daily-01"], true);
    assert_eq!(cli["name"], "daily-01");
    let out = dir.join("daily-01");
    assert_eq!(
        fs::metadata(&out).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let sum = Command::new("shasum")
        .args(["-a", "256"])
        .arg(out.join("manifest.json"))
        .output()
        .unwrap();
    assert!(sum.status.success());
    assert_eq!(
        cli["manifest_sha256"],
        String::from_utf8_lossy(&sum.stdout)
            .split_whitespace()
            .next()
            .unwrap()
    );
    reject(&mut c, &a, "daily-01", Code::AlreadyExists).await;
    let mut writer = c.clone();
    // 标签与发布记录处于同一事务，竞态两种顺序都必须产生可恢复的完整版本。
    let (snap, published) = timeout(Duration::from_secs(30), async {
        tokio::join!(
            c.create_backup(req(&a, request("point"))),
            writer.create_release(req(&a, release(&repo, "during")))
        )
    })
    .await
    .unwrap();
    let snap = snap.unwrap().into_inner();
    let during = published.unwrap().into_inner();
    call!(c, &a, create_release, release(&repo, "after"));
    let audit = call!(c, &a, audit, EventQuery::default());
    assert!(
        audit
            .events
            .iter()
            .any(|e| e.action == "backup.created" && e.detail.contains(&snap.manifest_sha256))
    );
    drop(c);
    drop(server);
    let mut restore = Command::new(SERVER);
    restored_database(&mut restore);
    assert!(
        restore
            .env("OPENGIT_DATA", &dest)
            .env("OPENGIT_RECOVERY_TOKEN", SECRET)
            .arg("restore")
            .arg(dir.join("point"))
            .status()
            .unwrap()
            .success()
    );
    let (_server, mut c) = start(&dest).await;
    let bare = git2::Repository::open_bare(dest.join("repos").join(&repo)).unwrap();
    for (tag, expected) in [
        ("before", Some(true)),
        ("during", None),
        ("after", Some(false)),
    ] {
        let item = c
            .get_release(req(
                SECRET,
                ReleaseKey {
                    repo: repo.clone(),
                    tag: tag.into(),
                },
            ))
            .await;
        let git = bare.refname_to_id(&format!("refs/tags/{tag}"));
        assert_eq!(git.is_ok(), item.is_ok());
        if let Some(required) = expected {
            assert_eq!(item.is_ok(), required);
        }
        match item {
            Ok(value) => {
                let oid = value.into_inner().oid;
                assert_eq!(git.unwrap().to_string(), oid);
                assert_eq!(
                    oid,
                    if tag == "before" {
                        &before.oid
                    } else {
                        &during.oid
                    }
                    .as_str()
                );
            }
            Err(e) => {
                assert_eq!(e.code(), Code::NotFound);
                assert_eq!(git.unwrap_err().code(), git2::ErrorCode::NotFound);
            }
        }
    }
}

// 冻结结束后才创建外置暂存目录。在复制较大对象期间提交一笔业务写入，
// 检查最终文件、元数据与 Git 均停在冻结点，且发布目录不与源共享 inode。
#[tokio::test]
async fn writes_during_copy() {
    use std::os::unix::fs::MetadataExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("data");
    let dir = tmp.path().join("backup");
    fs::create_dir(&dir).unwrap();
    let (server, mut c, _) = launch_configured(&root, false, 0, 0, Some(&dir)).await;
    let admin = activate(&mut c).await;
    let repo = upkeep::create(&mut c, &admin, "active").await;
    call!(c, &admin, create_release, release(&repo, "frozen"));
    let blob = root.join("blobs").join("a".repeat(32));
    fs::File::create(&blob)
        .unwrap()
        .set_len(128 * 1024 * 1024)
        .unwrap();
    let run = |mut client: Client, token: String, label: &'static str| {
        tokio::spawn(async move { client.create_backup(req(&token, request(label))).await })
    };
    let wait_stage = || async {
        timeout(Duration::from_secs(15), async {
            loop {
                if let Some(entry) = fs::read_dir(&dir)
                    .unwrap()
                    .flatten()
                    .find(|e| e.file_name().to_string_lossy().starts_with('.'))
                {
                    break entry.path();
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .expect("private staging directory")
    };
    let task = run(c.clone(), admin.clone(), "point");
    let stage = wait_stage().await;
    call!(c, &admin, create_release, release(&repo, "later"));
    assert!(stage.is_dir(), "write must complete before publication");
    task.await.unwrap().unwrap();
    let point = dir.join("point");
    let saved = point.join("blobs").join(blob.file_name().unwrap());
    assert_ne!(
        fs::metadata(&saved).unwrap().ino(),
        fs::metadata(&blob).unwrap().ino()
    );
    assert_eq!(fs::metadata(&blob).unwrap().nlink(), 1);
    let db = rusqlite::Connection::open(point.join("meta.db")).unwrap();
    let bare = git2::Repository::open_bare(point.join("repos").join(&repo)).unwrap();
    for (tag, expected) in [("frozen", true), ("later", false)] {
        let present: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM releases WHERE tag=?)",
                [tag],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(present, expected);
        assert_eq!(
            bare.refname_to_id(&format!("refs/tags/{tag}")).is_ok(),
            expected
        );
    }
    let other = call!(
        c,
        &admin,
        mint_token,
        TokenSpec {
            role: 5,
            name: "backup".into(),
            ..Default::default()
        }
    );
    let task = run(c.clone(), other.token, "revoked");
    let stage = wait_stage().await;
    call!(c, &admin, revoke_token, Key { id: other.id });
    assert_eq!(
        task.await.unwrap().unwrap_err().code(),
        Code::Unauthenticated
    );
    assert!(!stage.exists() && !dir.join("revoked").exists());
    assert_eq!(fs::metadata(&blob).unwrap().nlink(), 1);
    drop(server);
    // 模拟冻结后进程退出遗留的硬链接，只清理本服务专用名称。
    let abandoned = root
        .join("tmp")
        .join(format!(".opengit-freeze-{}", "c".repeat(32)));
    fs::create_dir(&abandoned).unwrap();
    fs::hard_link(&blob, abandoned.join("old")).unwrap();
    let keep = root.join("tmp/.opengit-freeze-unrelated");
    fs::create_dir(&keep).unwrap();
    let (_server, _) = start(&root).await;
    assert!(keep.is_dir() && !abandoned.exists());
    assert_eq!(fs::metadata(blob).unwrap().nlink(), 1);
}
