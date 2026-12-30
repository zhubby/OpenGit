// [INPUT]: schema.sql、可选激活密钥、账号密码、令牌摘要、SSH 登记 ID 和数据根目录
// [OUTPUT]: 实例与格式检查、SQLite 写入排队、按仓和全局事务、平台任务与派生索引事务、审计顺序、Webhook 与邮件同事务入队、快照清理、导入授权和退避状态
// [POS]: 业务 RPC 在阻塞线程池访问存储，搜索和任务心跳使用独立事务，外部心跳以令牌行锁协调撤权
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
        (None, None) => return Ok(hash(format!("{}{}", id(), id()))),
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
    pub(crate) languages: Arc<crate::repository_summary::LanguageCache>,
    sqlite: Option<Arc<SqliteWriter>>,
    _lock: Arc<File>,
    slots: Arc<Semaphore>,
    pub streams: Arc<Semaphore>,
    pub(crate) rotation_key: Arc<ring::hmac::Key>,
    pub(crate) imports: Arc<crate::import_grants::Registry>,
    pub(crate) mail_wake: Arc<tokio::sync::Notify>,
    pub(crate) webhook_wake: Arc<tokio::sync::Notify>,
    pub(crate) search_cursor_key: Arc<ring::hmac::Key>,
    pub(crate) lfs_key: Arc<ring::hmac::Key>,
    pub writes: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    pub(crate) home_stats_cache:
        Arc<std::sync::Mutex<std::collections::HashMap<String, (i64, HomeStats)>>>,
}
struct SqliteWriter {
    // 保留一条无事务的连接，让 SQLite 按正常阈值执行检查点。否则最后一个
    // 请求关闭连接时会独占数据库执行检查点并删除 WAL，下一次访问再重建。
    _idle: std::sync::Mutex<rusqlite::Connection>,
    turn: Arc<Semaphore>,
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
    pub token_expires: i64,
    pub service: bool,
    pub resource: std::cell::RefCell<String>,
    pub(crate) leases: std::cell::RefCell<Vec<crate::upkeep::Lease>>,
    pub journal: std::cell::RefCell<String>,
    pub(crate) mail_queued: std::cell::Cell<bool>,
    pub(crate) webhook_queued: std::cell::Cell<bool>,
    pub app: Option<&'a App>,
}

fn anonymous_read_method(method: &str) -> bool {
    matches!(
        method,
        "get_repository"
            | "list_repositories"
            | "get_capabilities"
            | "read_code"
            | "get_repository_code_stats"
            | "search_code"
            | "search_resources"
            | "search_symbols"
            | "compare_versions"
            | "verify_signature"
            | "list_forum_categories"
            | "get_forum_topic"
            | "list_forum_topics"
            | "list_forum_replies"
            | "get_wiki_page"
            | "list_wiki_pages"
            | "list_wiki_history"
            | "get_snippet"
            | "list_snippets"
            | "list_snippet_versions"
            | "list_items"
            | "get_item"
            | "list_metadata"
            | "list_comments"
            | "list_comment_page"
            | "timeline"
            | "list_reviews"
            | "list_review_page"
            | "list_review_history"
            | "list_checks"
            | "list_merge_versions"
            | "merge_status"
            | "list_relations"
            | "get_release"
            | "list_releases"
            | "list_assets"
            | "generate_release_notes"
            | "get_release_provenance"
            | "download_issue_attachment"
    )
}

pub fn auth<'a>(db: &'a Connection, root: &'a Path, digest: &str) -> R<Ctx<'a>> {
    let mut c = Ctx {
        db,
        root,
        user: String::new(),
        admin: false,
        scope: String::new(),
        permissions: Vec::new(),
        // Anonymous callers can read public repositories. Private repositories still
        // resolve to role 0 through Ctx::access.
        cap: 1,
        token: String::new(),
        token_expires: 0,
        service: false,
        resource: Default::default(),
        journal: Default::default(),
        mail_queued: Default::default(),
        webhook_queued: Default::default(),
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
        (
            c.user,
            c.admin,
            c.scope,
            c.cap,
            c.token,
            c.service,
            c.token_expires,
        ) = db
            .query_row(
                "SELECT t.login,p.admin,t.repo,t.role,t.id,t.service,t.expires
             FROM tokens t JOIN principals p ON p.name=t.login
             WHERE digest=? AND NOT disabled",
                [&digest],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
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
            self.token.is_empty() || self.token_expires > now(),
            unauth()
        );
        ensure!(
            self.permissions.is_empty() && self.scope.is_empty() && self.cap == 5 && !self.service,
            denied()
        );
        Ok(())
    }
    pub(crate) fn lock_events(&self) -> R<()> {
        // 全局审计和跨仓通知都按事件 ID 续读。先锁后取序号，防止较大 ID 提前提交。
        if self.db.postgres() {
            self.db
                .execute_batch("SELECT pg_advisory_xact_lock(1330071893)")?;
        }
        Ok(())
    }
    pub fn event(&self, repo: &str, action: &str, detail: &str, number: i64) -> R<i64> {
        self.lock_events()?;
        let eid=self.db.query_row(
            "INSERT INTO events(repo,actor,action,detail,number,created) VALUES(?,?,?,?,?,?) RETURNING id",
            params![repo,self.user,action,detail,number,now()],|r|r.get(0))?;
        let recipients = self.db.execute(
            "INSERT INTO inbox(login,event) SELECT login,? FROM prefs
             WHERE repo=? AND watch AND NOT mute AND login<>? ON CONFLICT DO NOTHING",
            params![eid, repo, self.user],
        )?;
        if recipients != 0 {
            crate::mail::enqueue(self, eid, "")?;
        }
        if !repo.is_empty() && crate::webhooks::enqueue(self.db, repo, action, eid)? > 0 {
            self.webhook_queued.set(true);
        }
        Ok(eid)
    }
    pub fn notify(&self, repo: &str, eid: i64, login: &str) -> R<()> {
        if login.is_empty() || login == self.user {
            return Ok(());
        }
        let added = self.db.execute(
            "INSERT INTO inbox(login,event) SELECT name,? FROM principals
             WHERE name=? AND kind='user' AND NOT EXISTS(
                SELECT 1 FROM prefs WHERE repo=? AND login=? AND mute
             ) ON CONFLICT DO NOTHING",
            params![eid, login, repo, login],
        )?;
        if added != 0 {
            crate::mail::enqueue(self, eid, login)?;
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
        crate::passwords::initialize(&mut db, &root)?;
        for dir in ["repos", "blobs", "pending", "tmp"] {
            fs::create_dir_all(root.join(dir))?;
        }
        crate::git::recover(&root, &mut db)?;
        crate::backup::cleanup(&root)?;
        let sqlite = match db {
            Connection::Local(db) => Some(Arc::new(SqliteWriter {
                _idle: std::sync::Mutex::new(db),
                turn: Arc::new(Semaphore::new(1)),
            })),
            Connection::Server(_) => None,
        };
        Ok(Self {
            sqlite,
            root: Arc::new(root),
            monitor: Arc::default(),
            mail_wake: Arc::default(),
            webhook_wake: Arc::default(),
            upkeep,
            limits: Arc::new(crate::security::Limits::new()?),
            search_index: Arc::default(),
            languages: Arc::default(),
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
            search_cursor_key: Arc::new(
                ring::hmac::Key::generate(
                    ring::hmac::HMAC_SHA256,
                    &ring::rand::SystemRandom::new(),
                )
                .map_err(|_| anyhow::anyhow!("symbol cursor key unavailable"))?,
            ),
            lfs_key: Arc::new(
                ring::hmac::Key::generate(
                    ring::hmac::HMAC_SHA256,
                    &ring::rand::SystemRandom::new(),
                )
                .map_err(|_| anyhow::anyhow!("LFS session key unavailable"))?,
            ),
            imports: Arc::default(),
            writes: Default::default(),
            home_stats_cache: Default::default(),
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
        self.execute_scoped(digest, read_only, None, f).await
    }
    pub(crate) async fn execute_scoped<T: Send + 'static>(
        &self,
        digest: String,
        read_only: bool,
        repository: Option<String>,
        f: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
    ) -> Result<T, Status> {
        let mode = if read_only {
            crate::database::Mode::Read
        } else if repository.is_some() {
            crate::database::Mode::Repository
        } else {
            crate::database::Mode::Write
        };
        self.execute_mode(digest, mode, repository, f).await
    }
    pub(crate) async fn execute_search<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
    ) -> Result<T, Status> {
        self.execute_mode(String::new(), crate::database::Mode::Search, None, f)
            .await
    }
    pub(crate) async fn execute_task<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
    ) -> Result<T, Status> {
        self.execute_mode(String::new(), crate::database::Mode::Task, None, f)
            .await
    }
    async fn execute_mode<T: Send + 'static>(
        &self,
        digest: String,
        mode: crate::database::Mode,
        repository: Option<String>,
        f: impl FnOnce(&Ctx) -> R<T> + Send + 'static,
    ) -> Result<T, Status> {
        let start = std::time::Instant::now();
        let app = self.clone();
        let permit = self.slots.clone().try_acquire_owned().map_err(|_| full())?;
        // SQLite 只有一个写者。在有限名额内按到达顺序等待，避免多个阻塞
        // 线程同时争抢 BEGIN IMMEDIATE。客户端断开后，正在执行的事务仍持有名额。
        let writer = if let Some(sqlite) = &self.sqlite
            && !matches!(mode, crate::database::Mode::Read)
        {
            Some(
                tokio::time::timeout(Duration::from_secs(5), sqlite.turn.clone().acquire_owned())
                    .await
                    .map_err(|_| full())?
                    .map_err(|_| full())?,
            )
        } else {
            None
        };
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let _writer = writer;
            let mut db = connect(&app.root)?;
            let tx = db.begin(mode)?;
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
            // paths 还包括 Git 的历史路径。这里仅解析锁对象，实际 RPC 保留原有路径语义。
            // 等锁后重新认证（凭据可能已自然过期），再从当前状态执行领域授权。
            let c = if matches!(mode, crate::database::Mode::Repository)
                && let Some(key) = repository.filter(|_| tx.postgres())
            {
                let id = c.git_repo(&key, 1)?.id;
                tx.lock_repository(&id)?;
                auth(&tx, &app.root, &digest)?
            } else {
                c
            };
            let c = Ctx {
                app: Some(&app),
                ..c
            };
            let out = f(&c)?;
            // 同一个自动化令牌可操作不同仓库。仅在提交尾段更新使用时间，避免长持令牌行锁。
            if !matches!(mode, crate::database::Mode::Read) && !c.token.is_empty() {
                tx.execute(
                    "UPDATE tokens SET last_used=? WHERE id=? AND last_used<?",
                    params![now(), c.token, now() - 60],
                )?;
            }
            let repo = c.journal.borrow().clone();
            // 引用更新通过日志中的原操作者写事件，也要在提交后唤醒投递循环。
            let mail = c.mail_queued.get() || !repo.is_empty();
            let wake = c.webhook_queued.get() || !repo.is_empty();
            drop(c);
            tx.commit()?;
            if mail {
                app.mail_wake.notify_one();
            }
            if wake {
                app.webhook_wake.notify_one();
            }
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
        self.rpc_scoped(req, method, f, None).await
    }
    pub(crate) async fn rpc_scoped<I: Message + 'static, O: Message + Default + 'static>(
        &self,
        req: Request<I>,
        method: &'static str,
        f: fn(&Ctx, I) -> R<O>,
        repository: Option<String>,
    ) -> Result<Response<O>, Status> {
        self.peer(&req)?;
        if matches!(
            method,
            "password_login"
                | "begin_password_login"
                | "complete_password_login"
                | "register"
                | "register_with_email_verification"
                | "verify_account_email"
                | "request_password_reset"
                | "complete_password_reset"
        ) {
            // 独立于数据库事务计数，认证失败回滚不会清空限流。
            let peer = req
                .remote_addr()
                .map(|a| a.ip().to_string())
                .unwrap_or_else(|| "local".into());
            self.limits.count_auth(
                format!("auth:{method}:{peer}"),
                if matches!(method, "register" | "register_with_email_verification") {
                    10
                } else if matches!(
                    method,
                    "complete_password_login" | "verify_account_email" | "complete_password_reset"
                ) {
                    20
                } else {
                    30
                },
            )?;
        }
        let key = req
            .metadata()
            .get("idempotency-key")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .to_string();
        let read_only = method.starts_with("list_")
            || method.starts_with("get_")
            || matches!(
                method,
                "stats"
                    | "health"
                    | "audit"
                    | "read_code"
                    | "get_repository_code_stats"
                    | "search_code"
                    | "search_symbols"
                    | "search_resources"
                    | "run_saved_search"
                    | "run_saved_resources_search"
                    | "compare_versions"
                    | "generate_release_notes"
                    | "get_release_provenance"
                    | "timeline"
                    | "merge_status"
                    | "verify_signature"
                    | "admin_list_organizations"
                    | "admin_get_organization"
                    | "admin_list_projects"
            );
        let digest = if matches!(
            method,
            "health"
                | "activate"
                | "accept_invite"
                | "password_login"
                | "begin_password_login"
                | "complete_password_login"
                | "register"
                | "register_with_email_verification"
                | "verify_account_email"
                | "request_password_reset"
                | "complete_password_reset"
        ) || (read_only && anonymous_read_method(method))
        {
            // Public repository reads may be called without a token. Repository-level
            // authorization still runs and only public repositories get role 1.
            req.metadata()
                .get("authorization")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("Bearer "))
                .map(hash)
                .unwrap_or_default()
        } else {
            bearer(&req)?
        };
        let input = req.into_inner();
        // 请求键按令牌和方法全局唯一。同键可指向不同仓库，继续使用独占写事务。
        let repository = repository.filter(|_| key.is_empty() && !read_only);
        // Git 发布持有共享写屏障。心跳只检查取消或按租约令牌续期，不能等发布结束。
        let heartbeat = key.is_empty()
            && matches!(method, "is_platform_task_cancelled" | "renew_platform_task");
        let run = move |c: &Ctx<'_>| {
            c.authorize(method)?;
            if heartbeat && c.db.postgres() {
                // 令牌撤销和停用账号都会删除令牌行。并发删除先提交时拒绝本次心跳，
                // 否则保护令牌到事务结束，仍允许并发刷新 last_used。
                ensure!(
                    c.db.query_row(
                        "SELECT id FROM tokens WHERE id=? FOR KEY SHARE",
                        [&c.token],
                        |_| Ok(()),
                    )
                    .optional()?
                    .is_some(),
                    unauth()
                );
            }
            if !read_only {
                crate::security::space(c.root, 0)?;
            }
            if key.is_empty() {
                return f(c, input);
            }
            ensure!(key.len() <= 128, bad("unsupported idempotency key"));
            // 缓存的是完整响应。重放也必须满足原操作的仓库权限。
            // 所有会改变 SCM 状态的仓库操作都走同一套回执缓存。这里的
            // 最低角色只用于重放前的资源存在性和可见性复核，领域方法
            // 仍会执行更严格的作者、保护规则和管理员校验。
            let min_role = match method {
                "create_repository" => 5,
                "update_repository"
                | "transfer_repository"
                | "delete_repository"
                | "restore_repository"
                | "purge_repository" => 1,
                "set_collaborator" | "set_path_rule" | "set_rules" | "set_ref_rule"
                | "create_webhook" | "update_webhook" | "delete_webhook" => 5,
                "create_release" | "update_release" | "delete_release" | "delete_asset" => 4,
                "merge" | "merge_with" | "retry_merge" | "cancel_merge" => 3,
                "merge_preview" => 3,
                "create_merge_request"
                | "review"
                | "commit_file"
                | "commit_files"
                | "apply_commit"
                | "change_ref" => 3,
                "restore_ref" => 4,
                "sync_fork" | "refresh_cross_merge" | "cross_merge" => 3,
                "report_check" => 1,
                "fork_repository" => 1,
                "create_issue" | "update_item" | "comment" | "delete_comment" => 1,
                "resolve_discussion" | "unapprove" => 3,
                "set_assignees" | "put_label" | "put_milestone" | "set_relation" => 2,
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
        };
        let result = if heartbeat {
            self.execute_mode(digest, crate::database::Mode::Task, None, run)
                .await
        } else {
            self.execute_scoped(digest, read_only, repository, run)
                .await
        };
        result.map(Response::new)
    }
}
