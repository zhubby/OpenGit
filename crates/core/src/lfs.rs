// [INPUT]: Git LFS 请求、HTTP 身份、仓库配额和 SHA-256 对象与在线磁盘预留
// [OUTPUT]: 批量协商、导入对象清单授权、按资源存储位置流式传输、派生引用共享、本地校验和孤立文件回收
// [POS]: 按仓库隔离，HTTP 与 gRPC 共享 LFS 传输上限，受权限、元数据库事务和实例锁保护
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    Access, git, maintenance,
    object_storage::{self, Resource},
    store::*,
    stream_limits::Transfer,
    transport::{self, Stream},
};
use git2::{ObjectType, Repository as Bare};
use ring::hmac;
use std::{collections::HashMap, time::Instant};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    time::{Duration, timeout},
};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Upload,
    Download,
}

#[derive(Clone, serde::Deserialize)]
pub struct Object {
    pub oid: String,
    pub size: i64,
}

pub enum Action {
    Transfer(String),
    Present,
    Missing,
    Invalid,
}

pub const TICKET_LIFETIME: i64 = 600;

fn signature_input(payload: &str, repo: &str, oid: &str, size: Option<i64>) -> String {
    let action = match size {
        Some(n) => format!("PUT {n}"),
        None => "GET".to_owned(),
    };
    format!("{payload} {repo} {oid} {action}")
}

/// 短期凭据仅用于同一对象和传输方向，撤权和过期检查仍由常规令牌认证执行。
///
/// # Errors
/// 签名过期、对象不符或令牌被撤销时返回未认证。
pub async fn redeem(
    app: &App,
    ticket: &str,
    repo: &str,
    oid: &str,
    size: Option<i64>,
) -> Result<(String, Access), Status> {
    let invalid = || Status::unauthenticated("invalid LFS ticket");
    let (payload, tag) = ticket.rsplit_once('.').ok_or_else(invalid)?;
    let input = signature_input(payload, repo, oid, size);
    hmac::verify(
        &app.lfs_key,
        input.as_bytes(),
        &hex::decode(tag).map_err(|_| invalid())?,
    )
    .map_err(|_| invalid())?;
    let (until, rest) = payload.split_once('.').ok_or_else(invalid)?;
    if until.parse::<i64>().map_err(|_| invalid())? <= now() {
        return Err(invalid());
    }
    let (token, id) = rest.split_once('.').ok_or_else(invalid)?;
    if token.starts_with("import_") {
        return Ok((
            id.to_owned(),
            app.imports.ticket(token).ok_or_else(invalid)?,
        ));
    }
    let token = token.to_owned();
    let access = app
        .run(String::new(), move |c| {
            c.db.query_row(
                "SELECT digest,login FROM tokens WHERE id=?",
                [&token],
                |row| {
                    Ok(Access {
                        digest: row.get(0)?,
                        login: Some(row.get(1)?),
                    })
                },
            )
            .optional()?
            .ok_or_else(unauth)
        })
        .await?;
    Ok((id.to_owned(), access))
}

fn valid(oid: &str) -> bool {
    oid.len() == 64
        && oid
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn path(dir: &Path, oid: &str) -> R<PathBuf> {
    ensure!(valid(oid), bad("invalid LFS oid"));
    Ok(dir.join("lfs/objects").join(&oid[..2]).join(oid))
}

fn size(db: &Connection, repo: &str, oid: &str) -> R<Option<i64>> {
    db.query_row(
        "SELECT size FROM lfs_objects WHERE repo=? AND oid=?",
        params![repo, oid],
        |row| row.get(0),
    )
    .optional()
}

fn authorize(c: &Ctx, login: Option<String>, repo: &str, operation: Operation) -> R<Repository> {
    // Public repositories allow anonymous object downloads. Uploads and all
    // private-repository access still require a matching authenticated login.
    let anonymous = login.is_none();
    if let Some(login) = login {
        ensure!(login.eq_ignore_ascii_case(&c.user), unauth());
    } else {
        ensure!(matches!(operation, Operation::Download), unauth());
    }
    c.require_any(match operation {
        Operation::Upload => &["lfs:write", "code:write"],
        Operation::Download => &["lfs:read", "code:read"],
    })?;
    if anonymous {
        // Check the visibility bit before resolving the repository through the
        // normal access gate. A private repository must produce an auth
        // challenge instead of looking like a missing public LFS endpoint.
        let candidate = c.lookup(repo)?;
        ensure!(candidate.public, unauth());
    }
    let repository = c.git_repo(
        repo,
        match operation {
            Operation::Upload => 3,
            Operation::Download => 1,
        },
    )?;
    // LFS object requests carry only an object ID, so there is no reliable
    // path to authorize against a repository path rule. Refuse the operation
    // while rules apply to this subject instead of allowing an object-ID
    // lookup to bypass a path deny.
    ensure!(
        !crate::path_rules::has_rules(
            c,
            &repository,
            match operation {
                Operation::Upload => "write",
                Operation::Download => "read",
            },
        )?,
        denied()
    );
    Ok(repository)
}

/// 查询当前仓库的对象，避免通过摘要探测其他仓库。
///
/// # Errors
/// 认证、仓库权限或元数据库访问失败时返回错误。
pub async fn batch(
    app: &App,
    access: Access,
    repo: String,
    op: Operation,
    objects: Vec<Object>,
) -> Result<Vec<(Object, Action)>, Status> {
    let key = app.lfs_key.clone();
    let (digest, grant) = app.imports.resolve(&access.digest);
    app.run(digest, move |c| {
        let r = authorize(c, access.login, &repo, op)?;
        ensure!(objects.len() <= 1000, bad("too many LFS objects"));
        let token = if let Some(permit) = &grant {
            permit.check(c, &r, matches!(op, Operation::Upload))?;
            for object in &objects {
                permit.object(&object.oid, Some(object.size))?;
            }
            permit.id()
        } else {
            &c.token
        };
        let ids = objects.iter()
            .filter(|o| valid(&o.oid))
            .map(|o| &o.oid)
            .collect::<Vec<_>>();
        let query = c.db.dialect(
            "SELECT oid,size FROM lfs_objects WHERE repo=? AND oid IN (SELECT value FROM json_each(?))",
            "SELECT oid,size FROM lfs_objects WHERE repo=? AND oid IN (SELECT jsonb_array_elements_text(?::jsonb))",
        );
        let stored: HashMap<String, i64> = c.db
            .rows(query, params![r.id,encode(&ids)?], |row| Ok((row.get(0)?,row.get(1)?)))?
            .into_iter()
            .collect();
        let payload = format!("{}.{}.{}", now() + TICKET_LIFETIME, token, r.id);
        let mut items = Vec::with_capacity(objects.len());
        for object in objects {
            let action = match (stored.get(&object.oid), op) {
                _ if !valid(&object.oid) || object.size < 0 => Action::Invalid,
                (Some(&n), _) if n != object.size => Action::Invalid,
                (Some(_), Operation::Upload) => Action::Present,
                (None, Operation::Download) => Action::Missing,
                _ => {
                    let length = matches!(op, Operation::Upload).then_some(object.size);
                    let input = signature_input(&payload, &repo, &object.oid, length);
                    let tag = hmac::sign(&key, input.as_bytes());
                    Action::Transfer(format!("{payload}.{}", hex::encode(tag.as_ref())))
                }
            };
            items.push((object, action));
        }
        Ok(items)
    }).await
}

fn space(c: &Ctx, r: &Repository, object: &Object) -> R<()> {
    ensure!(
        valid(&object.oid) && object.size >= 0,
        bad("invalid LFS object")
    );
    if let Some(n) = size(c.db, &r.id, &object.oid)? {
        ensure!(n == object.size, bad("LFS size mismatch"));
        return Ok(());
    }
    let file = path(&git::path(c, r), &object.oid)?;
    // 若上一次落盘后事务未提交，已落盘的同名文件已计入占用。
    let previous = match fs::symlink_metadata(file) {
        Ok(meta) if meta.is_file() => i64::try_from(meta.len())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        _ => return Err(blocked("unexpected LFS object path")),
    };
    ensure!(
        object.size <= r.quota - (maintenance::usage(c, r)? - previous),
        full()
    );
    Ok(())
}

// HTTP 客户端收到 Content-Length 指定的字节数后即可结束，必须先验证末块再交给客户端。
struct VerifiedObject {
    oid: String,
    remaining: i64,
    sha: Sha256,
}

impl VerifiedObject {
    fn new(oid: String, remaining: i64) -> Self {
        Self {
            oid,
            remaining,
            sha: Sha256::new(),
        }
    }

    async fn next(&mut self, file: &mut (impl AsyncRead + Unpin), buf: &mut [u8]) -> R<usize> {
        let n = file.read(buf).await?;
        self.remaining -= n as i64;
        ensure!(
            self.remaining >= 0 && (n > 0 || self.remaining == 0),
            Status::data_loss("LFS size mismatch")
        );
        self.sha.update(&buf[..n]);
        if self.remaining == 0 {
            ensure!(
                (n == 0 || file.read(&mut [0]).await? == 0)
                    && hex::encode(self.sha.clone().finalize()) == self.oid,
                Status::data_loss("LFS file damaged")
            );
        }
        Ok(n)
    }
}

/// 分块校验输入，只发布摘要和长度都正确的文件。
///
/// # Errors
/// 无写权限、配额不足、流超时、校验或落盘失败时返回错误。
pub async fn upload(
    app: &App,
    access: Access,
    repo: String,
    object: Object,
    mut input: impl AsyncRead + Unpin,
) -> Result<(), Status> {
    let _permit = app.stream_limits.transfer(Transfer::Lfs).await?;
    let check = object.clone();
    let (digest, grant) = app.imports.resolve(&access.digest);
    let initial = grant.clone();
    let (id, previous) = app
        .run(digest.clone(), move |c| {
            let r = authorize(c, access.login, &repo, Operation::Upload)?;
            if let Some(permit) = initial {
                permit.check(c, &r, true)?;
                permit.object(&check.oid, Some(check.size))?;
            }
            c.check_space(object.size.max(0) as u64)?;
            space(c, &r, &check)?;
            // 重试只复用已登记且摘要正确的对象，缺失或损坏时仍允许重新上传修复。
            let previous = if size(c.db, &r.id, &check.oid)?.is_some() {
                object_storage::source(c, Resource::Lfs(r.id.clone(), check.oid), check.size).ok()
            } else {
                None
            };
            Ok((r.id, previous))
        })
        .await?;
    let tmp = tempfile::NamedTempFile::new_in(app.root.join("tmp")).map_err(|_| full())?;
    let mut file = tokio::fs::File::from_std(tmp.reopen().map_err(|_| full())?);
    let mut remaining = object.size;
    let mut sha = Sha256::new();
    let mut buf = vec![0; 65536];
    let mut checked = Instant::now();
    loop {
        let n = timeout(Duration::from_secs(30), input.read(&mut buf))
            .await
            .map_err(|_| Status::deadline_exceeded("upload inactive"))?
            .map_err(|_| Status::invalid_argument("invalid LFS body"))?;
        if n == 0 {
            break;
        }
        if checked.elapsed() >= Duration::from_secs(2) {
            let key = id.clone();
            let current = grant.clone();
            app.run(digest.clone(), move |c| {
                let r = c.repo(&key, 3)?;
                if let Some(permit) = current {
                    permit.check(c, &r, true)?;
                }
                Ok(())
            })
            .await?;
            checked = Instant::now();
        }
        remaining -= n as i64;
        if remaining < 0 {
            return Err(Status::invalid_argument("LFS size mismatch"));
        }
        sha.update(&buf[..n]);
        file.write_all(&buf[..n]).await.map_err(|_| full())?;
    }
    if remaining != 0 || hex::encode(sha.finalize()) != object.oid {
        return Err(Status::invalid_argument("LFS digest or size mismatch"));
    }
    file.flush().await.map_err(|_| full())?;
    file.sync_all().await.map_err(|_| full())?;
    drop(file);
    let repo_id = id.clone();
    let pending = object.clone();
    let authorize_upload = move |c: &Ctx| {
        let r = c.repo(&repo_id, 3)?;
        c.writable(&repo_id)?;
        if let Some(permit) = &grant {
            permit.check(c, &r, true)?;
            permit.object(&pending.oid, Some(pending.size))?;
        }
        space(c, &r, &pending)
    };
    if let Some(previous) = previous
        && let Ok(mut old) = previous.open(object.size as u64).await
    {
        let mut verify = VerifiedObject::new(object.oid.clone(), object.size);
        while let Ok(n) = verify.next(&mut old, &mut buf).await {
            if n == 0 {
                return app.run(digest, authorize_upload).await;
            }
        }
    }
    object_storage::publish(
        app,
        digest,
        Resource::Lfs(id.clone(), object.oid.clone()),
        tmp,
        authorize_upload,
        move |c| {
            let inserted = c.db.execute(
                "INSERT INTO lfs_objects(repo,oid,size) VALUES(?,?,?) ON CONFLICT DO NOTHING",
                params![id, object.oid, object.size],
            )?;
            if inserted == 1 {
                c.event(&id, "lfs.upload", &object.oid, 0)?;
            }
            Ok(())
        },
    )
    .await
}

/// 返回内容长度和有背压的对象流，传输中定期复核读权限。
///
/// # Errors
/// 认证失败、对象不存在、数据损坏或达到流上限时返回错误。
pub async fn download(
    app: &App,
    access: Access,
    repo: String,
    oid: String,
) -> Result<(i64, Stream<Vec<u8>>), Status> {
    let permit = app.stream_limits.transfer(Transfer::Lfs).await?;
    let (digest, grant) = app.imports.resolve(&access.digest);
    let initial = grant.clone();
    let (id, length, oid, source) = app
        .run(digest.clone(), move |c| {
            let r = authorize(c, access.login, &repo, Operation::Download)?;
            if let Some(permit) = &initial {
                permit.check(c, &r, false)?;
                permit.object(&oid, None)?;
            }
            ensure!(valid(&oid), bad("invalid LFS object"));
            let n = size(c.db, &r.id, &oid)?.ok_or_else(absent)?;
            if let Some(permit) = initial {
                permit.object(&oid, Some(n))?;
            }
            let source = object_storage::source(c, Resource::Lfs(r.id.clone(), oid.clone()), n)?;
            Ok((r.id, n, oid, source))
        })
        .await?;
    let mut file = source.open(length as u64).await.map_err(status)?;
    let app = app.clone();
    let stream = transport::pipe(move |tx| async move {
        let _permit = permit;
        let mut verify = VerifiedObject::new(oid, length);
        let mut checked = Instant::now();
        loop {
            let mut chunk = vec![0; 65536];
            let n = verify.next(&mut file, &mut chunk).await?;
            if n == 0 {
                break;
            }
            if checked.elapsed() >= Duration::from_secs(2) {
                let key = id.clone();
                let current = grant.clone();
                app.run(digest.clone(), move |c| {
                    let r = c.repo(&key, 1)?;
                    if let Some(permit) = current {
                        permit.check(c, &r, false)?;
                    }
                    Ok(())
                })
                .await?;
                checked = Instant::now();
            }
            chunk.truncate(n);
            if timeout(Duration::from_secs(30), tx.send(Ok(chunk)))
                .await?
                .is_err()
            {
                break;
            }
        }
        Ok(())
    })
    .into_inner();
    Ok((length, stream))
}

/// 通过 gRPC 按仓库路径解析 LFS pointer 并下载原文件。
///
/// 与 Git LFS 的对象 ID 入口不同，这条路径先执行文件路径规则，再读取
/// pointer 对应的对象，避免仅凭 oid 绕过路径授权。
pub async fn download_file(
    app: &App,
    req: Request<LfsFileQuery>,
) -> Result<Response<Stream<Chunk>>, Status> {
    let digest = crate::store::bearer(&req)?;
    let x = req.into_inner();
    if !(!x.repo.is_empty()
        && !x.revision.is_empty()
        && !x.path.is_empty()
        && x.path.len() <= 4096
        && !x.path.contains(['\0', '\n', '\r', '\t'])
        && x.path
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".." | ".git")))
    {
        return Err(Status::invalid_argument("invalid LFS file path"));
    }
    let permit = app.stream_limits.transfer(Transfer::Lfs).await?;
    let (id, length, oid, source) = app
        .run(digest.clone(), {
            let x = x.clone();
            move |c| {
                c.require_any(&["lfs:read", "code:read"])?;
                let r = c.repo(&x.repo, 1)?;
                crate::path_rules::check(c, &r, &x.path, "read")?;
                let dir = git::path(c, &r);
                let revision = git::resolve(&dir, &x.revision)?;
                let bare = Bare::open_bare(&dir)?;
                let commit = bare.find_commit(revision.parse()?)?;
                let entry = commit.tree()?.get_path(std::path::Path::new(&x.path))?;
                ensure!(
                    entry.kind() == Some(ObjectType::Blob),
                    bad("LFS path is not a file")
                );
                let blob = bare.find_blob(entry.id())?;
                let (oid, declared) =
                    pointer(blob.content()).ok_or_else(|| bad("file is not an LFS pointer"))?;
                let registered = size(c.db, &r.id, oid)?.ok_or_else(absent)?;
                ensure!(registered == declared, blocked("LFS pointer size mismatch"));
                let source = object_storage::source(
                    c,
                    Resource::Lfs(r.id.clone(), oid.to_owned()),
                    registered,
                )?;
                Ok((r.id, registered, oid.to_owned(), source))
            }
        })
        .await?;
    let mut file = source.open(length as u64).await.map_err(status)?;
    let app = app.clone();
    let stream = transport::pipe(move |tx| async move {
        let _permit = permit;
        let mut verify = VerifiedObject::new(oid, length);
        let mut checked = Instant::now();
        loop {
            let mut chunk = vec![0; 65536];
            let n = verify.next(&mut file, &mut chunk).await?;
            if n == 0 {
                break;
            }
            if checked.elapsed() >= Duration::from_secs(2) {
                let key = id.clone();
                let repo = x.repo.clone();
                let file_path = x.path.clone();
                app.run(digest.clone(), move |c| {
                    let r = c.repo(&repo, 1)?;
                    crate::path_rules::check(c, &r, &file_path, "read")?;
                    ensure!(r.id == key, denied());
                    Ok(())
                })
                .await?;
                checked = Instant::now();
            }
            chunk.truncate(n);
            if timeout(
                Duration::from_secs(30),
                tx.send(Ok(Chunk {
                    meta: None,
                    data: chunk,
                })),
            )
            .await?
            .is_err()
            {
                break;
            }
        }
        Ok(())
    })
    .into_inner();
    Ok(Response::new(stream))
}

fn pointer(bytes: &[u8]) -> Option<(&str, i64)> {
    let lines = std::str::from_utf8(bytes).ok()?.lines().collect::<Vec<_>>();
    if lines.first()? != &"version https://git-lfs.github.com/spec/v1" {
        return None;
    }
    let oid = lines
        .iter()
        .skip(1)
        .find_map(|line| line.strip_prefix("oid sha256:"))?;
    let length = lines
        .iter()
        .skip(1)
        .find_map(|line| line.strip_prefix("size "))?
        .parse()
        .ok()?;
    (valid(oid)
        && length >= 0
        && lines.iter().skip(1).all(|line| {
            line.starts_with("oid sha256:")
                || line.starts_with("size ")
                || line.strip_prefix("ext-").is_some_and(|rest| {
                    rest.split_once(char::is_whitespace)
                        .is_some_and(|(name, value)| !name.is_empty() && !value.trim().is_empty())
                })
        }))
    .then_some((oid, length))
}

// 只传播本次复制的可达指针，避免模板和跨仓评审暴露源仓其他分支的附件。
pub(crate) fn copy(
    c: &Ctx,
    source: &Repository,
    target: &Repository,
    src: &git2::Odb<'_>,
    objects: &std::collections::HashSet<git2::Oid>,
    mut budget: i64,
) -> R<()> {
    let mut files = HashMap::new();
    for &id in objects {
        let (n, kind) = src.read_header(id)?;
        if n > 1024 || kind != git2::ObjectType::Blob {
            continue;
        }
        let obj = src.read(id)?;
        let Some((oid, length)) = pointer(obj.data()) else {
            continue;
        };
        if files.contains_key(oid) || size(c.db, &target.id, oid)?.is_some() {
            continue;
        }
        if size(c.db, &source.id, oid)? != Some(length) {
            continue;
        }
        budget = budget.checked_sub(length).ok_or_else(full)?;
        ensure!(budget >= 0, full());
        files.insert(oid.to_owned(), length);
    }
    for (oid, n) in files {
        if !object_storage::share_lfs(c.db, &source.id, &target.id, &oid)? {
            let from = path(&git::path(c, source), &oid)?;
            let to = path(&git::path(c, target), &oid)?;
            let dir = to.parent().ok_or_else(absent)?;
            fs::create_dir_all(dir)?;
            let tmp = tempfile::NamedTempFile::new_in(c.root.join("tmp"))?;
            ensure!(
                fs::copy(&from, tmp.path())? == n as u64 && maintenance::digest(tmp.path())? == oid,
                blocked("LFS file damaged")
            );
            tmp.as_file().sync_all()?;
            tmp.persist(to.as_path())?;
            fs::File::open(dir)?.sync_all()?;
        }
        c.db.execute(
            "INSERT INTO lfs_objects(repo,oid,size) VALUES(?,?,?)",
            params![target.id, oid, n],
        )?;
    }
    Ok(())
}

pub(crate) fn verify(db: &Connection, repo: &str, dir: &Path) -> R<()> {
    for (oid, n) in db.rows(
        "SELECT oid,size FROM lfs_objects l WHERE repo=? AND NOT EXISTS
        (SELECT 1 FROM settings s WHERE s.key='resource-ref/lfs/' || l.repo || '/' || l.oid)",
        [&repo],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
    )? {
        let file = path(dir, &oid)?;
        let meta = fs::symlink_metadata(&file)?;
        ensure!(
            meta.is_file() && meta.len() == n as u64 && maintenance::digest(&file)? == oid,
            "{repo}: LFS object {oid} damaged"
        );
    }
    Ok(())
}

pub(crate) fn gc(db: &Connection, repo: &str, dir: &Path) -> R<()> {
    let root = dir.join("lfs/objects");
    if !root.try_exists()? {
        return Ok(());
    }
    ensure!(
        fs::symlink_metadata(dir.join("lfs"))?.is_dir() && fs::symlink_metadata(&root)?.is_dir(),
        "unexpected LFS directory"
    );
    for prefix in fs::read_dir(root)? {
        let prefix = prefix?;
        if !prefix.file_type()?.is_dir() {
            continue;
        }
        for entry in fs::read_dir(prefix.path())? {
            let entry = entry?;
            let oid = entry.file_name();
            if entry.file_type()?.is_file()
                && let Some(oid) = oid.to_str()
                && valid(oid)
                && path(dir, oid)? == entry.path()
                && size(db, repo, oid)?.is_none()
            {
                fs::remove_file(entry.path())?;
            }
        }
    }
    Ok(())
}
