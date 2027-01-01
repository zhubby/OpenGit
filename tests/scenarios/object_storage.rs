// [INPUT]: 回环 S3 测试服务、独立实例、真实 gRPC 和停服命令
// [OUTPUT]: 资源存储配置权限、三类前缀探测与密钥轮换、Issue 和评论附件读写、存储切换、旧登记兼容、校验、备份恢复及回收回归
// [POS]: 仅使用临时测试凭据和自建目录，不接触外部桶
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

#[path = "resource_storage.rs"]
mod resources;

const TEST_KEY: &str = "journey-test-access";
const TEST_SECRET: &str = "journey-test-secret";
const ROTATED: &str = "journey-rotated-access";

#[derive(Default)]
struct Bucket {
    objects: HashMap<String, Vec<u8>>,
    requests: Vec<(String, String)>,
    deny_lfs: bool,
}

struct S3 {
    endpoint: String,
    bucket: Arc<Mutex<Bucket>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for S3 {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl S3 {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let bucket = Arc::new(Mutex::new(Bucket::default()));
        let data = Arc::clone(&bucket);
        let task = tokio::spawn(async move {
            loop {
                let (socket, _) = listener.accept().await.unwrap();
                let mut reader = tokio::io::BufReader::new(socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                let mut parts = line.split_whitespace();
                let method = parts.next().unwrap();
                let (path, query) = parts.next().unwrap().split_once('?').unwrap();
                let object = path.strip_prefix("/opengit/demo/").unwrap();
                let (kind, id) = object.split_once('/').unwrap();
                assert!(matches!(
                    kind,
                    "issue-attachments" | "release-assets" | "lfs"
                ));
                assert!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
                assert!(!query.contains(TEST_SECRET) && query.contains("X-Amz-Signature="));
                let key = query
                    .split("X-Amz-Credential=")
                    .nth(1)
                    .unwrap()
                    .split(['%', '/'])
                    .next()
                    .unwrap();
                let mut len = 0;
                loop {
                    let mut header = String::new();
                    assert_ne!(reader.read_line(&mut header).await.unwrap(), 0);
                    if header == "\r\n" {
                        break;
                    }
                    if let Some(n) = header.to_ascii_lowercase().strip_prefix("content-length: ") {
                        len = n.trim().parse().unwrap();
                    }
                }
                assert!(len <= 1024 * 1024);
                let mut body = vec![0; len];
                reader.read_exact(&mut body).await.unwrap();
                let (status, bytes) = {
                    let mut state = data.lock().unwrap();
                    state.requests.push((method.into(), key.into()));
                    match method {
                        _ if !matches!(key, TEST_KEY | ROTATED)
                            || (state.deny_lfs && kind == "lfs") =>
                        {
                            ("403 Forbidden", b"denied".to_vec())
                        }
                        "PUT" => {
                            state.objects.insert(object.into(), body);
                            ("200 OK", vec![])
                        }
                        "GET" => match state.objects.get(object) {
                            Some(bytes) => ("200 OK", bytes.clone()),
                            None => ("404 Not Found", vec![]),
                        },
                        "DELETE" => {
                            state.objects.remove(object);
                            ("204 No Content", vec![])
                        }
                        _ => panic!("unexpected S3 method"),
                    }
                };
                let mut socket = reader.into_inner();
                let response = format!(
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    bytes.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
                socket.write_all(&bytes).await.unwrap();
            }
        });
        Self {
            endpoint,
            bucket,
            task,
        }
    }

    fn command(&self) -> Command {
        let mut command = Command::new(SERVER);
        command
            .env("OPENGIT_S3_ALLOWED_ORIGINS", &self.endpoint)
            .env("OPENGIT_VERIFY_INTERVAL_SECONDS", "0")
            .env("OPENGIT_GC_INTERVAL_SECONDS", "0");
        command
    }

    fn patch(&self) -> ObjectStoragePatch {
        ObjectStoragePatch {
            enabled: true,
            endpoint: self.endpoint.clone(),
            region: "us-east-1".into(),
            bucket: "opengit".into(),
            prefix: "demo".into(),
            path_style: true,
            access_key_id: TEST_KEY.into(),
            secret_access_key: TEST_SECRET.into(),
            revision: 0,
            local_path: String::new(),
        }
    }

    fn requests(&self) -> usize {
        self.bucket.lock().unwrap().requests.len()
    }

    async fn offline(&self, root: &Path, args: &[&str], expected: bool) {
        let mut command = self.command();
        command.env("OPENGIT_DATA", root).args(args);
        let result = tokio::process::Command::from(command)
            .output()
            .await
            .unwrap();
        assert_eq!(
            result.status.success(),
            expected,
            "{args:?} {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[tokio::test]
async fn settings_permissions_probe_and_rotation() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let s3 = S3::start().await;
    let (server, mut c, _) = spawn_server(root, s3.command()).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let scoped = call!(
        c,
        &a,
        mint_token,
        TokenSpec {
            role: 5,
            scopes: vec!["events:read".into()],
            ..Default::default()
        }
    )
    .token;
    let initial = call!(c, &a, get_object_storage_settings, Empty {});
    assert!(!initial.enabled && !initial.has_credentials && initial.revision == 0);
    let mut patch = s3.patch();
    for token in [&b, &scoped] {
        assert_eq!(
            c.get_object_storage_settings(req(token, Empty {}))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.test_object_storage(req(token, patch.clone()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
        assert_eq!(
            c.update_object_storage_settings(req(token, patch.clone()))
                .await
                .unwrap_err()
                .code(),
            Code::PermissionDenied
        );
    }
    let mut wrong = patch.clone();
    wrong.secret_access_key.clear();
    assert_eq!(
        c.test_object_storage(req(&a, wrong))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    let mut replay = req(&a, patch.clone());
    replay
        .metadata_mut()
        .insert("idempotency-key", "not-cacheable".parse().unwrap());
    assert_eq!(
        c.update_object_storage_settings(replay)
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    assert_eq!(s3.requests(), 0);
    call!(c, &a, test_object_storage, patch.clone());
    {
        let state = s3.bucket.lock().unwrap();
        assert!(state.objects.is_empty());
        for method in ["PUT", "GET", "DELETE"] {
            assert_eq!(
                state.requests.iter().filter(|(m, _)| m == method).count(),
                3
            );
        }
    }
    assert_eq!(call!(c, &a, get_object_storage_settings, Empty {}), initial);
    assert!(!root.join("object-storage.key").exists());
    let saved = call!(c, &a, update_object_storage_settings, patch.clone());
    assert!(saved.enabled && saved.has_credentials && saved.revision == 1);
    assert_eq!(saved.endpoint, s3.endpoint);
    assert_eq!(s3.requests(), 18);
    assert_eq!(
        c.update_object_storage_settings(req(&a, patch.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(s3.requests(), 18);
    patch.revision = saved.revision;
    s3.bucket.lock().unwrap().deny_lfs = true;
    assert_eq!(
        c.update_object_storage_settings(req(&a, patch.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    assert_eq!(call!(c, &a, get_object_storage_settings, Empty {}), saved);
    assert!(s3.bucket.lock().unwrap().objects.is_empty());
    s3.bucket.lock().unwrap().deny_lfs = false;
    let mut invalid = patch.clone();
    invalid.access_key_id = "denied-access".into();
    let err = c
        .update_object_storage_settings(req(&a, invalid))
        .await
        .unwrap_err();
    assert_eq!(err.code(), Code::FailedPrecondition);
    assert!(!err.message().contains("denied-access") && !err.message().contains("X-Amz-"));
    assert_eq!(call!(c, &a, get_object_storage_settings, Empty {}), saved);
    patch.access_key_id.clear();
    patch.secret_access_key.clear();
    let mut changed = patch.clone();
    changed.bucket = "different".into();
    assert_eq!(
        c.test_object_storage(req(&a, changed))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    call!(c, &a, test_object_storage, patch.clone());
    let rotated = call!(
        c,
        &a,
        update_object_storage_settings,
        ObjectStoragePatch {
            access_key_id: ROTATED.into(),
            secret_access_key: "rotated-secret".into(),
            ..patch.clone()
        }
    );
    assert_eq!(rotated.revision, 2);
    let audit = call!(c, &a, list_access_log, Page::default());
    assert!(
        audit
            .events
            .iter()
            .any(|event| event.action == "object_storage.enabled")
    );
    let view = format!("{rotated:?} {audit:?}");
    for secret in [TEST_KEY, TEST_SECRET, ROTATED, "rotated-secret"] {
        assert!(!view.contains(secret));
    }
    drop(server);
    let (_server, mut c, _) = spawn_server(root, s3.command()).await;
    assert_eq!(call!(c, &a, get_object_storage_settings, Empty {}), rotated);
    patch.revision = rotated.revision;
    call!(c, &a, test_object_storage, patch);
    assert_eq!(
        s3.bucket.lock().unwrap().requests.last().unwrap().1,
        ROTATED
    );
}

async fn upload(c: &mut Client, token: &str, repo: &str, data: &[u8]) -> IssueAttachmentKey {
    let mut chunks = vec![IssueAttachmentChunk {
        meta: Some(IssueAttachmentUpload {
            repo: repo.into(),
            name: "image.png".into(),
            content_type: "image/png".into(),
            size: data.len() as i64,
            ..Default::default()
        }),
        data: vec![],
    }];
    chunks.extend(data.chunks(65536).map(|part| IssueAttachmentChunk {
        meta: None,
        data: part.to_vec(),
    }));
    let uploaded = call!(
        c,
        token,
        upload_issue_attachment,
        tokio_stream::iter(chunks)
    );
    IssueAttachmentKey {
        repo: repo.into(),
        id: uploaded.id,
    }
}

async fn download(
    c: &mut Client,
    token: &str,
    key: &IssueAttachmentKey,
) -> Result<Vec<u8>, tonic::Status> {
    let mut stream = c
        .download_issue_attachment(req(token, key.clone()))
        .await?
        .into_inner();
    let mut result = vec![];
    while let Some(chunk) = stream.message().await? {
        result.extend(chunk.data);
    }
    Ok(result)
}

fn portable(backup: &Path, key: &IssueAttachmentKey, data: &[u8]) {
    assert_eq!(fs::read(backup.join("blobs").join(&key.id)).unwrap(), data);
    assert!(!backup.join("object-storage.key").exists());
    let db = rusqlite::Connection::open_with_flags(
        backup.join("meta.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let remaining: i64 = db
        .query_row(
            "SELECT count(*) FROM settings WHERE key='object-storage' OR key LIKE 's3-attachment/%'
         OR key LIKE 'resource-s3/%' OR key LIKE 'resource-disk/%' OR key LIKE 'resource-ref/%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn issue_and_comment_storage_switch_backup_and_restore() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    let backups = dir.path().join("backups");
    let online = backups.join("online");
    let offline = backups.join("offline");
    let restored = dir.path().join("restore");
    fs::create_dir(&backups).unwrap();
    let s3 = S3::start().await;
    let mut command = s3.command();
    command.env("OPENGIT_BACKUP_DIR", &backups);
    let (server, mut c, _) = spawn_server(&root, command).await;
    let a = activate(&mut c).await;
    let b = invite(&mut c, &a).await;
    let repo = upkeep::create(&mut c, &a, "demo").await;
    let local = upload(&mut c, &a, &repo, b"local").await;
    let issue = call!(
        c,
        &a,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "files".into(),
            attachment_ids: vec![local.id.clone()],
            ..Default::default()
        }
    );
    assert_eq!(
        fs::read(root.join("blobs").join(&local.id)).unwrap(),
        b"local"
    );
    let enabled = call!(c, &a, update_object_storage_settings, s3.patch());
    assert_eq!(download(&mut c, &a, &local).await.unwrap(), b"local");
    let bytes = vec![0xa5; 131073];
    let remote = upload(&mut c, &a, &repo, &bytes).await;
    assert!(!root.join("blobs").join(&remote.id).exists());
    let remote_key = format!("issue-attachments/{}", remote.id);
    assert_eq!(s3.bucket.lock().unwrap().objects[&remote_key], bytes);
    let requests = s3.requests();
    assert_eq!(
        download(&mut c, &a, &remote).await.unwrap_err().code(),
        Code::NotFound
    );
    let comment = call!(
        c,
        &a,
        comment,
        Discussion {
            repo: repo.clone(),
            number: issue.number,
            body: "screenshot".into(),
            attachment_ids: vec![remote.id.clone()],
            ..Default::default()
        }
    );
    assert_eq!(comment.attachments[0].id, remote.id);
    assert!(download(&mut c, &b, &remote).await.is_err());
    assert_eq!(s3.requests(), requests);
    assert_eq!(download(&mut c, &a, &remote).await.unwrap(), bytes);
    let disabled = call!(
        c,
        &a,
        update_object_storage_settings,
        ObjectStoragePatch {
            revision: enabled.revision,
            ..Default::default()
        }
    );
    assert!(!disabled.enabled && disabled.has_credentials);
    assert_eq!(disabled.remote_attachments, 1);
    let mut changed = s3.patch();
    changed.revision = disabled.revision;
    changed.prefix = "other".into();
    assert_eq!(
        c.update_object_storage_settings(req(&a, changed))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    let next = upload(&mut c, &a, &repo, b"next").await;
    assert_eq!(
        fs::read(root.join("blobs").join(&next.id)).unwrap(),
        b"next"
    );
    assert_eq!(download(&mut c, &a, &remote).await.unwrap(), bytes);
    let check = Repo { repo: repo.clone() };
    call!(c, &a, verify_repository, check.clone());
    let maintenance = MaintenanceRequest {
        repo: repo.clone(),
        gc: true,
    };
    let report = call!(c, &a, run_maintenance, maintenance.clone());
    assert_eq!((report.completed, report.failed), (1, 0));
    let corrupt = || {
        s3.bucket
            .lock()
            .unwrap()
            .objects
            .get_mut(&remote_key)
            .unwrap()[0] ^= 1
    };
    corrupt();
    assert_eq!(
        download(&mut c, &a, &remote).await.unwrap_err().code(),
        Code::DataLoss
    );
    assert!(c.verify_repository(req(&a, check)).await.is_err());
    let report = call!(c, &a, run_maintenance, maintenance);
    assert_eq!((report.completed, report.failed), (0, 1));
    assert_eq!(report.issues[0].reason, "verify");
    assert!(
        c.create_backup(req(
            &a,
            BackupRequest {
                name: "damaged".into()
            }
        ))
        .await
        .is_err()
    );
    assert!(!backups.join("damaged").exists());
    corrupt();
    call!(
        c,
        &a,
        create_backup,
        BackupRequest {
            name: "online".into()
        }
    );
    portable(&online, &remote, &bytes);
    drop(server);

    // 停服后重建只有附件存储能力时的配置和位置记录，继续检验旧对象的读取与退役。
    let saved = if root.join("postgres.id").exists() {
        "(value::jsonb - 'local_path')::text"
    } else {
        "json_remove(value,'$.local_path')"
    };
    prepare_legacy_volume(
        &root,
        36,
        &format!(
            "UPDATE settings SET value={saved} WHERE key='object-storage';
             DELETE FROM settings WHERE key LIKE 'resource-ref/issue-attachments/%';
             UPDATE settings SET key=replace(key,'resource-s3/issue-attachments/','s3-attachment/'),
             value='stored' WHERE key LIKE 'resource-s3/issue-attachments/%';"
        ),
    )
    .await;
    let (server, mut c, _) = spawn_server(&root, s3.command()).await;
    let legacy = call!(c, &a, get_object_storage_settings, Empty {});
    assert!(legacy.local_path.is_empty());
    assert_eq!((legacy.remote_resources, legacy.remote_attachments), (1, 1));
    assert_eq!(download(&mut c, &a, &remote).await.unwrap(), bytes);
    drop(server);

    corrupt();
    s3.offline(&root, &["verify"], false).await;
    s3.offline(&root, &["backup", offline.to_str().unwrap()], false)
        .await;
    assert!(!offline.exists());
    corrupt();
    s3.offline(&root, &["verify"], true).await;
    s3.offline(&root, &["backup", offline.to_str().unwrap()], true)
        .await;
    portable(&offline, &remote, &bytes);
    // 恢复同一 ID 后附件转为本地。只回收原先登记的远端对象，保留同前缀的其他对象。
    let unrelated = format!("issue-attachments/{}", "b".repeat(32));
    s3.bucket
        .lock()
        .unwrap()
        .objects
        .insert(unrelated.clone(), b"other".to_vec());
    s3.offline(
        &root,
        &[
            "restore-repo",
            offline.to_str().unwrap(),
            &repo,
            "--replace",
        ],
        true,
    )
    .await;
    s3.offline(&root, &["gc"], true).await;
    {
        let state = s3.bucket.lock().unwrap();
        assert!(!state.objects.contains_key(&remote_key));
        assert_eq!(state.objects[&unrelated], b"other");
    }
    let (server, mut c, _) = spawn_server(&root, s3.command()).await;
    assert_eq!(download(&mut c, &a, &remote).await.unwrap(), bytes);
    assert_eq!(
        call!(c, &a, get_object_storage_settings, Empty {}).remote_attachments,
        0
    );
    drop(server);
    drop(s3);
    // 换机恢复没有 S3 服务、凭据或原实例卷密钥。
    let mut restore = Command::new(SERVER);
    restored_database(&mut restore);
    assert!(
        restore
            .env("OPENGIT_DATA", &restored)
            .env("OPENGIT_RECOVERY_TOKEN", SECRET)
            .arg("restore")
            .arg(&online)
            .status()
            .unwrap()
            .success()
    );
    let (_server, mut c) = start(&restored).await;
    let settings = call!(c, SECRET, get_object_storage_settings, Empty {});
    assert!(!settings.enabled && !settings.has_credentials && settings.remote_attachments == 0);
    assert_eq!(download(&mut c, SECRET, &remote).await.unwrap(), bytes);
    assert_eq!(download(&mut c, SECRET, &local).await.unwrap(), b"local");
}
