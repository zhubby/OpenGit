// [INPUT]: 自建数据卷、两个独立资源目录、回环 S3、真实 gRPC 与 Git LFS HTTP
// [OUTPUT]: 目录校验、资源存储切换、跨目录与重启读取、重复上传、已删除发布附件与 LFS 备份恢复及派生仓库回归
// [POS]: 复用 object_storage 的测试桶、授权与附件工具，只访问本次测试创建的文件
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use ring::digest::{SHA256, digest};
use std::path::PathBuf;

fn local(revision: u64, path: &Path) -> ObjectStoragePatch {
    ObjectStoragePatch {
        revision,
        local_path: path.to_str().unwrap().into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn disk_path_probe_and_revision() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let root = dir.join("data");
    let disk = dir.join("资源 文件");
    let file = dir.join("not-a-directory");
    let redirected = dir.join("redirected");
    fs::create_dir(&disk).unwrap();
    fs::create_dir(&redirected).unwrap();
    std::os::unix::fs::symlink(&disk, redirected.join("lfs")).unwrap();
    fs::write(&file, b"unchanged").unwrap();
    let (server, mut c) = start(&root).await;
    let admin = activate(&mut c).await;
    let reader = invite(&mut c, &admin).await;
    let patch = local(0, &disk);
    assert_eq!(
        c.test_object_storage(req(&reader, patch.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied,
    );
    for bad in [
        local(0, Path::new("relative")),
        local(0, &file),
        local(0, &dir.join("missing")),
        local(0, &redirected),
        local(0, &root.join("repos")),
        ObjectStoragePatch {
            bucket: "unused".into(),
            ..patch.clone()
        },
    ] {
        assert!(
            c.test_object_storage(req(&admin, bad.clone()))
                .await
                .is_err()
        );
        assert!(
            c.update_object_storage_settings(req(&admin, bad))
                .await
                .is_err()
        );
    }
    assert_eq!(fs::read(&file).unwrap(), b"unchanged");
    assert!(fs::read_dir(&disk).unwrap().next().is_none());
    call!(c, &admin, test_object_storage, patch.clone());
    for category in ["issue-attachments", "release-assets", "lfs"] {
        assert!(fs::read_dir(disk.join(category)).unwrap().next().is_none());
    }
    let initial = call!(c, &admin, get_object_storage_settings, Empty {});
    assert_eq!(initial.revision, 0);
    assert!(initial.local_path.is_empty() && !initial.enabled);
    let saved = call!(c, &admin, update_object_storage_settings, patch.clone());
    assert_eq!(saved.local_path, patch.local_path);
    assert_eq!(saved.revision, 1);
    assert!(!saved.enabled && !saved.has_credentials);
    assert_eq!(
        c.update_object_storage_settings(req(&admin, patch))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    drop(server);
    let (_server, mut c) = start(&root).await;
    assert_eq!(
        call!(c, &admin, get_object_storage_settings, Empty {}),
        saved
    );
    let reset = call!(
        c,
        &admin,
        update_object_storage_settings,
        ObjectStoragePatch {
            revision: saved.revision,
            ..Default::default()
        }
    );
    assert!(reset.local_path.is_empty() && !reset.enabled);
    assert_eq!(reset.revision, 2);
}

async fn lfs_object(endpoint: &str, token: &str, method: &'static str, bytes: &[u8]) -> String {
    let oid = hex::encode(digest(&SHA256, bytes));
    let endpoint = endpoint.to_owned();
    let auth = lfs::basic("alice", token);
    let path = format!("objects/{oid}");
    let data = if method == "PUT" {
        bytes.to_vec()
    } else {
        Vec::new()
    };
    // 回环 S3 服务也在此运行时调度，不能同步阻塞其读写。
    let (status, body) =
        tokio::task::spawn_blocking(move || lfs::exchange(&endpoint, &auth, method, &path, &data))
            .await
            .unwrap();
    assert_eq!(status, 200);
    if method == "GET" {
        assert_eq!(body, bytes);
    }
    oid
}

async fn asset(c: &mut Client, token: &str, repo: &str, name: &str, data: &[u8]) -> Asset {
    let frames = tokio_stream::iter([
        Chunk {
            meta: Some(Asset {
                repo: repo.into(),
                tag: "v1".into(),
                name: name.into(),
                size: data.len() as i64,
                ..Default::default()
            }),
            data: vec![],
        },
        Chunk {
            meta: None,
            data: data.to_vec(),
        },
    ]);
    call!(c, token, upload, frames)
}

async fn contents(mut stream: tonic::Streaming<Chunk>) -> Vec<u8> {
    let mut body = vec![];
    while let Some(chunk) = stream.message().await.unwrap() {
        body.extend(chunk.data);
    }
    body
}

struct Resources {
    attachment: IssueAttachmentKey,
    asset: Asset,
    oid: String,
    data: Vec<u8>,
}

impl Resources {
    async fn write(c: &mut Client, token: &str, endpoint: &str, repo: &str, name: &str) -> Self {
        let data = name.as_bytes().repeat(1024);
        let asset = asset(c, token, repo, name, &data).await;
        let oid = lfs_object(endpoint, token, "PUT", &data).await;
        let attachment = upload(c, token, repo, &data).await;
        call!(
            c,
            token,
            create_issue,
            NewItem {
                repo: repo.into(),
                title: name.into(),
                attachment_ids: vec![attachment.id.clone()],
                ..Default::default()
            }
        );
        Self {
            attachment,
            asset,
            oid,
            data,
        }
    }

    async fn check(&self, c: &mut Client, token: &str, endpoint: &str) {
        assert_eq!(
            download(c, token, &self.attachment).await.unwrap(),
            self.data
        );
        let key = AssetKey {
            repo: self.asset.repo.clone(),
            name: self.asset.name.clone(),
            tag: self.asset.tag.clone(),
        };
        assert_eq!(contents(call!(c, token, download, key)).await, self.data);
        lfs_object(endpoint, token, "GET", &self.data).await;
    }

    fn default_paths(&self, root: &Path) -> [PathBuf; 3] {
        [
            root.join("blobs").join(&self.attachment.id),
            root.join("blobs").join(&self.asset.id),
            root.join("repos")
                .join(&self.asset.repo)
                .join("lfs/objects")
                .join(&self.oid[..2])
                .join(&self.oid),
        ]
    }

    fn disk_paths(&self, disk: &Path) -> [PathBuf; 3] {
        let mut files = fs::read_dir(disk.join("lfs")).unwrap();
        let object = files.next().unwrap().unwrap().path();
        assert!(files.next().is_none());
        [
            disk.join("issue-attachments").join(&self.attachment.id),
            disk.join("release-assets").join(&self.asset.id),
            object,
        ]
    }
}

fn serve(s3: &S3, backups: &Path) -> Command {
    let mut command = s3.command();
    command
        .env("OPENGIT_GIT_HTTP_LISTEN", "127.0.0.1:0")
        .env("OPENGIT_BACKUP_DIR", backups);
    command
}

#[tokio::test]
async fn disk_s3_disk_roundtrip_and_portable_backup() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let root = dir.join("data");
    let backups = dir.join("backups");
    let first = dir.join("first");
    let second = dir.join("second");
    for path in [&backups, &first, &second] {
        fs::create_dir(path).unwrap();
    }
    let s3 = S3::start().await;
    let (server, mut c, urls) = spawn_server(&root, serve(&s3, &backups)).await;
    let a = activate(&mut c).await;
    let repo = upkeep::create(&mut c, &a, "demo").await;
    call!(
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
    call!(c, &a, update_object_storage_settings, local(0, &first));
    let disk_a = Resources::write(&mut c, &a, &urls[0], &repo, "first").await;
    let enabled = call!(
        c,
        &a,
        update_object_storage_settings,
        ObjectStoragePatch {
            revision: 1,
            ..s3.patch()
        }
    );
    assert_eq!(enabled.remote_resources, 0);
    let remote = Resources::write(&mut c, &a, &urls[0], &repo, "cloud").await;
    {
        let bucket = s3.bucket.lock().unwrap();
        assert_eq!(bucket.objects.len(), 3);
        for kind in ["issue-attachments/", "release-assets/", "lfs/"] {
            assert!(
                bucket
                    .objects
                    .iter()
                    .any(|(key, bytes)| key.starts_with(kind) && bytes == &remote.data)
            );
        }
    }
    let saved = call!(c, &a, update_object_storage_settings, local(2, &second));
    assert_eq!((saved.remote_resources, saved.remote_attachments), (3, 1));
    // 同一个 LFS 对象重传不新增登记，也不会把旧文件搬到新目录。
    for set in [&disk_a, &remote] {
        assert_eq!(lfs_object(&urls[0], &a, "PUT", &set.data).await, set.oid);
    }
    assert_eq!(call!(c, &a, get_object_storage_settings, Empty {}), saved);
    let disk_b = Resources::write(&mut c, &a, &urls[0], &repo, "second").await;
    for (set, disk) in [(&disk_a, &first), (&disk_b, &second)] {
        for path in set.disk_paths(disk) {
            assert_eq!(fs::read(path).unwrap(), set.data);
        }
    }
    let sets = [&disk_a, &remote, &disk_b];
    for set in sets {
        assert!(set.default_paths(&root).iter().all(|p| !p.exists()));
    }
    drop(server);
    let (server, mut c, urls) = spawn_server(&root, serve(&s3, &backups)).await;
    assert_eq!(call!(c, &a, get_object_storage_settings, Empty {}), saved);
    for set in sets {
        set.check(&mut c, &a, &urls[0]).await;
    }
    let key = Repo { repo: repo.clone() };
    let summary = call!(c, &a, get_repository, key.clone());
    assert_eq!(summary.lfs_objects, 3);
    assert_eq!(
        summary.lfs_bytes,
        sets.iter().map(|v| v.data.len() as i64).sum::<i64>()
    );
    call!(c, &a, verify_repository, key.clone());
    let asset = disk_a.disk_paths(&first)[1].clone();
    fs::write(&asset, vec![0; disk_a.data.len()]).unwrap();
    assert!(c.verify_repository(req(&a, key)).await.is_err());
    fs::write(&asset, &disk_a.data).unwrap();
    let backup = backups.join("all");
    call!(c, &a, create_backup, BackupRequest { name: "all".into() });
    portable(&backup, &remote.attachment, &remote.data);
    for set in sets {
        for path in set.default_paths(&backup) {
            assert_eq!(fs::read(path).unwrap(), set.data);
        }
    }
    // 删除后尚未执行回收。恢复时不得重新绑定旧 S3 对象。
    call!(
        c,
        &a,
        delete_asset,
        AssetKey {
            repo: repo.clone(),
            tag: remote.asset.tag.clone(),
            name: remote.asset.name.clone(),
        }
    );
    drop(server);
    // 单仓恢复将文件转回实例默认位置，回收时不能误删同一目录中的无关文件。
    let unrelated = first.join("release-assets").join("b".repeat(32));
    fs::write(&unrelated, b"keep").unwrap();
    let old = [disk_a.disk_paths(&first), disk_b.disk_paths(&second)];
    s3.offline(
        &root,
        &["restore-repo", backup.to_str().unwrap(), &repo, "--replace"],
        true,
    )
    .await;
    s3.offline(&root, &["gc"], true).await;
    assert_eq!(fs::read(unrelated).unwrap(), b"keep");
    assert!(s3.bucket.lock().unwrap().objects.is_empty());
    assert!(old.iter().flatten().all(|p| !p.exists()));
    let (_server, mut c, urls) = spawn_server(&root, serve(&s3, &backups)).await;
    let restored = call!(c, &a, get_object_storage_settings, Empty {});
    assert_eq!(restored.local_path, saved.local_path);
    assert_eq!(restored.remote_resources, 0);
    for set in sets {
        set.check(&mut c, &a, &urls[0]).await;
    }
}

async fn read_pointer(c: &mut Client, token: &str, repo: &str, bytes: &[u8]) {
    let query = LfsFileQuery {
        repo: repo.into(),
        revision: "main".into(),
        path: "file.bin".into(),
    };
    assert_eq!(contents(call!(c, token, download_lfs, query)).await, bytes);
}

#[tokio::test]
async fn s3_lfs_fork_survives_source_restore_and_gc() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let root = dir.join("data");
    let backup = dir.join("backup");
    let s3 = S3::start().await;
    let (server, mut c, urls) = spawn_server(&root, serve(&s3, &dir)).await;
    let a = activate(&mut c).await;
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
    call!(c, &a, update_object_storage_settings, s3.patch());
    let data = b"object kept by the fork";
    let oid = lfs_object(&urls[0], &a, "PUT", data).await;
    let pointer = format!(
        "version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize {}\n",
        data.len()
    );
    call!(
        c,
        &a,
        commit_file,
        FileChange {
            repo: repo.clone(),
            branch: "main".into(),
            message: "add pointer".into(),
            path: "file.bin".into(),
            content: pointer.into_bytes(),
            ..Default::default()
        }
    );
    let saved = call!(c, &a, get_object_storage_settings, Empty {});
    assert_eq!((saved.remote_resources, saved.remote_attachments), (1, 0));
    let mut changed = s3.patch();
    changed.revision = saved.revision;
    changed.prefix = "other".into();
    assert_eq!(
        c.update_object_storage_settings(req(&a, changed))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let fork = call!(
        c,
        &a,
        fork_repository,
        ForkSpec {
            repo: repo.clone(),
            name: "derived".into(),
            ..Default::default()
        }
    );
    for id in [&repo, &fork.id] {
        read_pointer(&mut c, &a, id, data).await;
    }
    drop(server);
    s3.offline(&root, &["backup", backup.to_str().unwrap()], true)
        .await;
    for id in [&repo, &fork.id] {
        let object = backup
            .join("repos")
            .join(id)
            .join("lfs/objects")
            .join(&oid[..2])
            .join(&oid);
        assert_eq!(fs::read(object).unwrap(), data);
    }
    s3.offline(
        &root,
        &["restore-repo", backup.to_str().unwrap(), &repo, "--replace"],
        true,
    )
    .await;
    s3.offline(&root, &["gc"], true).await;
    let (_server, mut c, _) = spawn_server(&root, serve(&s3, &dir)).await;
    for id in [&repo, &fork.id] {
        read_pointer(&mut c, &a, id, data).await;
    }
}
