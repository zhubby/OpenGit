// [INPUT]: schema.sql、激活密钥、令牌摘要、SSH 登记 ID 和数据根目录
// [OUTPUT]: 新实例初始化与格式检查、应用上下文、维护状态、队列和 RPC 事务执行器、统一错误与事件
// [POS]: 业务 RPC 在阻塞线程池访问存储，只读检索共享不可变对象的目录与文本过滤索引
// [PROTOCOL]: Update this header on change, then check AGENTS.md

pub(crate) use crate::database::{Bind, Connection, OptionalExtension, Row, connect, params};
pub use anyhow::{Result as R, ensure};
pub use opengit_proto::api::*;
use prost::Message;
pub use serde_json::{from_str as decode, to_string as encode};
pub use sha2::{Digest, Sha256};
use std::fs::File;
pub use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Semaphore;
pub use tonic::{Request, Response, Status};

pub fn now() -> i64 {
    std::time::UNIX_EPOCH
        .elapsed()
        .unwrap_or_default()
        .as_secs() as i64
}
pub fn id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
pub fn hash(data: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(data))
}
pub fn bad(s: &str) -> anyhow::Error {
    Status::invalid_argument(s.to_string()).into()
}
pub fn denied() -> anyhow::Error {
    Status::permission_denied("insufficient permission").into()
}
pub fn absent() -> anyhow::Error {
    Status::not_found("not found").into()
}
pub fn stale() -> anyhow::Error {
    Status::aborted("stale version or ref").into()
}
pub fn blocked(s: &str) -> anyhow::Error {
    Status::failed_precondition(s.to_string()).into()
}
pub fn full() -> Status {
    Status::resource_exhausted("capacity exceeded")
}
pub fn unauth() -> anyhow::Error {
    Status::unauthenticated("invalid credential").into()
}
pub fn status(e: anyhow::Error) -> Status {
    if let Some(s) = e.downcast_ref::<Status>() {
        return s.clone();
    }
    if let Some(code) = e
        .downcast_ref::<tokio_postgres::Error>()
        .and_then(|e| e.code())
    {
        if code.code().starts_with("23") {
            return Status::already_exists("duplicate or invalid relation");
        }
        if matches!(code.code(), "55P03" | "53100") {
            return full();
        }
    }
    match e.downcast_ref::<rusqlite::Error>() {
        Some(rusqlite::Error::QueryReturnedNoRows) => return Status::not_found("not found"),
        Some(rusqlite::Error::SqliteFailure(err, _)) => match err.code {
            rusqlite::ErrorCode::ConstraintViolation => {
                return Status::already_exists("duplicate or invalid relation");
            }
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DiskFull => return full(),
            _ => (),
        },
        _ => (),
    }
    let trace = id();
    eprintln!("operation {trace}: {e}");
    Status::internal(format!("operation {trace}"))
}
pub fn name(s: &str) -> R<String> {
    ensure!(
        (1..=80).contains(&s.len())
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            && !s.ends_with('.')
            && !s.contains(".."),
        bad("invalid name")
    );
    Ok(s.to_ascii_lowercase())
}
pub fn limit(n: i64) -> i64 {
    if n == 0 { 50 } else { n.clamp(1, 200) }
}
pub fn list<T, const N: usize>(
    db: &Connection,
    sql: &str,
    args: [&dyn Bind; N],
    f: impl FnMut(&Row<'_>) -> R<T>,
) -> R<Vec<T>> {
    db.rows(sql, args, f)
}
pub fn jsons<T: serde::de::DeserializeOwned, const N: usize>(
    db: &Connection,
    sql: &str,
    args: [&dyn Bind; N],
) -> R<Vec<T>> {
    list(db, sql, args, |r| r.get::<_, String>(0))?
        .iter()
        .map(|s| Ok(decode(s)?))
        .collect()
}
pub fn setting(db: &Connection, key: &str) -> R<String> {
    db.query_row("SELECT value FROM settings WHERE key=?", [&key], |r| {
        r.get(0)
    })
}
fn bootstrap() -> R<String> {
    let secret = match (crate::config("BOOTSTRAP"), crate::config("BOOTSTRAP_FILE")) {
        (Some(value), None) => value
            .into_string()
            .map_err(|_| bad("bootstrap must be UTF-8"))?,
        (None, Some(path)) => fs::read_to_string(path)?
            .trim_end_matches(['\r', '\n'])
            .to_owned(),
        (None, None) => anyhow::bail!("OPENGIT_BOOTSTRAP or OPENGIT_BOOTSTRAP_FILE required"),
        _ => anyhow::bail!("set only one bootstrap source"),
    };
    ensure!(secret.len() >= 24, "bootstrap must have at least 24 bytes");
    Ok(hash(secret))
}
pub fn lock(path: &Path) -> R<File> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    let f = File::create(path.join("instance.lock"))?;
    f.try_lock().map_err(|_| blocked("instance locked"))?;
    Ok(f)
}
#[derive(Clone)]
pub struct App {
    pub root: Arc<PathBuf>,
    pub(crate) monitor: Arc<crate::monitor::Monitor>,
    pub(crate) upkeep: Arc<crate::upkeep::Upkeep>,
    pub(crate) limits: Arc<crate::security::Limits>,
    pub(crate) search_index: Arc<crate::discovery::SearchIndex>,
    _lock: Arc<File>,
    slots: Arc<Semaphore>,
    pub streams: Arc<Semaphore>,
    pub(crate) rotation_key: Arc<ring::hmac::Key>,
    pub(crate) lfs_key: Arc<ring::hmac::Key>,
    pub writes: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
}
pub struct Ctx<'a> {
    pub(crate) db: &'a Connection,
    pub root: &'a Path,
    pub user: String,
    pub admin: bool,
    pub scope: String,
    pub(crate) permissions: Vec<String>,
    pub cap: i64,
    pub token: String,
    pub service: bool,
    pub resource: std::cell::RefCell<String>,
    pub(crate) leases: std::cell::RefCell<Vec<crate::upkeep::Lease>>,
    pub journal: std::cell::RefCell<String>,
    pub app: Option<&'a App>,
}
pub fn auth<'a>(db: &'a Connection, root: &'a Path, digest: &str) -> R<Ctx<'a>> {
    let mut c = Ctx {
        db,
        root,
        user: String::new(),
        admin: false,
        scope: String::new(),
        permissions: Vec::new(),
        cap: 0,
        token: String::new(),
        service: false,
        resource: Default::default(),
        journal: Default::default(),
        leases: Default::default(),
        app: None,
    };
    if let Some(key) = digest.strip_prefix("ssh:") {
        let (login,scope,write):(String,String,i64) = db.query_row(
            "SELECT k.login,s.repo,s.writable FROM ssh_keys k JOIN principals p ON p.name=k.login JOIN ssh_policy s ON s.id=k.id WHERE k.id=? AND NOT p.disabled AND (s.expires=0 OR s.expires>?)",
            params![key,now()], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
        ).optional()?.ok_or_else(unauth)?;
        c.cap = if scope.is_empty() {
            5
        } else if write == 1 {
            3
        } else {
            1
        };
        c.scope = scope;
        c.user = login;
    } else if !digest.is_empty() {
        (c.user, c.admin, c.scope, c.cap, c.token, c.service) = db
            .query_row(
                "SELECT t.login,p.admin,t.repo,t.role,t.id,t.service
             FROM tokens t JOIN principals p ON p.name=t.login
             WHERE digest=? AND expires>? AND NOT disabled",
                params![digest, now()],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(unauth)?;
        if let Some(list) = db
            .query_row(
                "SELECT scopes FROM token_scopes WHERE id=?",
                [&c.token],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            c.permissions = list.split(',').map(str::to_owned).collect();
            crate::security::validate(&c.permissions)?;
        }
        c.admin &= c.permissions.is_empty() && c.scope.is_empty() && c.cap == 5 && !c.service;
    }
    Ok(c)
}
impl Ctx<'_> {
    pub fn unrestricted(&self) -> R<()> {
        ensure!(
            self.permissions.is_empty() && self.scope.is_empty() && self.cap == 5 && !self.service,
            denied()
        );
        Ok(())
    }
    pub fn event(&self, repo: &str, action: &str, detail: &str, number: i64) -> R<i64> {
        let eid=self.db.query_row(
            "INSERT INTO events(repo,actor,action,detail,number,created) VALUES(?,?,?,?,?,?) RETURNING id",
            params![repo,self.user,action,detail,number,now()],|r|r.get(0))?;
        self.db.execute("INSERT INTO inbox(login,event) SELECT login,? FROM prefs WHERE repo=? AND watch AND NOT mute AND login<>? ON CONFLICT DO NOTHING",params![eid,repo,self.user])?;
        Ok(eid)
    }
    pub fn notify(&self, repo: &str, eid: i64, login: &str) -> R<()> {
        if !login.is_empty() && login != self.user {
            self.db.execute("INSERT INTO inbox(login,event) SELECT name,? FROM principals WHERE name=? AND kind='user' AND NOT EXISTS(SELECT 1 FROM prefs WHERE repo=? AND login=? AND mute) ON CONFLICT DO NOTHING",params![eid,login,repo,login])?;
        }
        Ok(())
    }
    pub fn writable(&self, id: &str) -> R<()> {
        if let Some(app) = self.app {
            ensure!(
                !app.writes.lock().unwrap().contains(id),
                blocked("push active")
            );
        }
        ensure!(
            !self.root.join("pending").join(id).exists(),
            blocked("recovery required")
        );
        Ok(())
    }
}
pub fn bearer<T>(req: &Request<T>) -> Result<String, Status> {
    let token = req
        .metadata()
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .ok_or_else(|| Status::unauthenticated("missing bearer token"))?;
    Ok(hash(token))
}
impl App {
    pub fn open(path: &Path) -> R<Self> {
        let upkeep = Arc::new(crate::upkeep::Upkeep::new()?);
        let guard = lock(path)?;
        let root = path.canonicalize()?;
        ensure!(rusqlite::version_number() >= 3051003, "SQLite too old");
        let fresh =
            !root.join("meta.db").try_exists()? && !root.join("postgres.id").try_exists()?;
        if fresh {
            for entry in fs::read_dir(&root)? {
                ensure!(
                    entry?.file_name() == "instance.lock",
                    "new instance requires an empty data directory"
                );
            }
        }
        let secret = fresh.then(bootstrap).transpose()?;
        let mut db = connect(&root)?;
        crate::migrations::prepare(&root, &mut db, secret)?;
        for dir in ["repos", "blobs", "pending", "tmp"] {
            fs::create_dir_all(root.join(dir))?;
        }
        crate::git::recover(&root, &mut db)?;
        Ok(Self {
            root: Arc::new(root),
            monitor: Arc::default(),
            upkeep,
            limits: Arc::new(crate::security::Limits::new()?),
            search_index: Arc::default(),
            _lock: Arc::new(guard),
            slots: Arc::new(Semaphore::new(32)),
            streams: Arc::new(Semaphore::new(8)),
            rotation_key: Arc::new(
                ring::hmac::Key::generate(
                    ring::hmac::HMAC_SHA256,
                    &ring::rand::SystemRandom::new(),
                )
                .map_err(|_| anyhow::anyhow!("token rotation key unavailable"))?,
            ),
            lfs_key: Arc::new(
                ring::hmac::Key::generate(
                    ring::hmac::HMAC_SHA256,
                    &ring::rand::SystemRandom::new(),
                )
                .map_err(|_| anyhow::anyhow!("LFS session key unavailable"))?,
            ),
            writes: Default::default(),
        })
    }
    pub async fn run<T: Send + 'static>(
        &self,
        digest: String,
        f: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
    ) -> Result<T, Status> {
        self.execute(digest, false, f).await
    }
    pub(crate) async fn execute<T: Send + 'static>(
        &self,
        digest: String,
        read_only: bool,
        f: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
    ) -> Result<T, Status> {
        let start = std::time::Instant::now();
        let app = self.clone();
        let permit = self.slots.clone().try_acquire_owned().map_err(|_| full())?;
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let mut db = connect(&app.root)?;
            let tx = db.begin(if read_only {
                crate::database::Mode::Read
            } else {
                crate::database::Mode::Write
            })?;
            let c = match auth(&tx, &app.root, &digest) {
                Ok(c) => c,
                Err(e) => {
                    drop(tx);
                    if e.downcast_ref::<Status>()
                        .is_some_and(|s| s.code() == tonic::Code::Unauthenticated)
                    {
                        let _ = auth(&db, &app.root, "")?.access_log("auth.failed", "");
                    }
                    return Err(e);
                }
            };
            if !c.user.is_empty() {
                app.limits.count(format!("user:{}", c.user))?;
                if !c.token.is_empty() {
                    app.limits.count(format!("token:{}", c.token))?;
                }
            }
            let c = Ctx {
                app: Some(&app),
                ..c
            };
            if !read_only && !c.token.is_empty() {
                tx.execute(
                    "UPDATE tokens SET last_used=? WHERE id=? AND last_used<?",
                    params![now(), c.token, now() - 60],
                )?;
            }
            let out = f(&c)?;
            let repo = c.journal.borrow().clone();
            drop(c);
            tx.commit()?;
            if !repo.is_empty() {
                let _ = fs::remove_file(app.root.join("pending").join(repo));
            }
            Ok(out)
        })
        .await
        .map_err(|_| Status::internal("worker aborted"))?
        .map_err(status);
        self.record_request(start);
        result
    }
    pub async fn rpc<I: Message + 'static, O: Message + Default + 'static>(
        &self,
        req: Request<I>,
        method: &'static str,
        f: fn(&Ctx, I) -> R<O>,
    ) -> Result<Response<O>, Status> {
        self.peer(&req)?;
        let digest = if matches!(method, "health" | "activate" | "accept_invite") {
            String::new()
        } else {
            bearer(&req)?
        };
        let key = req
            .metadata()
            .get("idempotency-key")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .to_string();
        let input = req.into_inner();
        let read_only = method.starts_with("list_")
            || method.starts_with("get_")
            || matches!(
                method,
                "stats"
                    | "health"
                    | "audit"
                    | "read_code"
                    | "search_code"
                    | "run_saved_search"
                    | "compare_versions"
                    | "generate_release_notes"
                    | "get_release_provenance"
                    | "timeline"
                    | "merge_status"
                    | "verify_signature"
            );
        self.execute(digest, read_only, move |c| {
            c.authorize(method)?;
            if !read_only {
                crate::security::space(c.root, 0)?;
            }
            if key.is_empty() {
                return f(c, input);
            }
            ensure!(key.len() <= 128, bad("unsupported idempotency key"));
            // 缓存的是完整响应。重放也必须满足原操作的仓库权限。
            let min_role = match method {
                "create_repository" => 5,
                "create_release" | "merge" => 4,
                "create_merge_request" | "commit_file" | "change_ref" => 3,
                "create_issue" | "comment" => 1,
                _ => return Err(bad("unsupported idempotency key")),
            };
            let fingerprint = hash(input.encode_to_vec());
            let previous =
                c.db.query_row(
                    "SELECT digest,repo,result FROM requests WHERE actor=? AND method=? AND key=?",
                    params![c.token, method, key],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Vec<u8>>(2)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((d, repo, bytes)) = previous {
                c.repo(&repo, min_role)?;
                ensure!(d == fingerprint, stale());
                return Ok(O::decode(&*bytes)?);
            }
            let out = f(c, input)?;
            c.db.execute(
                "INSERT INTO requests VALUES(?,?,?,?,?,?)",
                params![
                    c.token,
                    method,
                    key,
                    fingerprint,
                    *c.resource.borrow(),
                    out.encode_to_vec()
                ],
            )?;
            Ok(out)
        })
        .await
        .map(Response::new)
    }
}
