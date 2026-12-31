// [INPUT]: 本地 SQLite 或 TLS PostgreSQL 连接与参数化查询
// [OUTPUT]: 实例内有界连接复用与卷标记探活、全局、单仓、平台任务和派生索引事务、类型绑定、行解码和后端选择
// [POS]: 只在阻塞工作线程执行，两个引擎共用领域授权，任务和索引事务不持有全局 PostgreSQL 写屏障
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Context, Result, ensure};
use std::{fs, ops::Deref, path::Path, time::Duration};
use tokio::runtime::Runtime;
use tokio_postgres::{
    Client, Config,
    config::SslMode,
    types::{FromSqlOwned, ToSql, Type},
};
use tokio_postgres_rustls::MakeRustlsConnect;

pub(crate) trait Bind: rusqlite::ToSql + ToSql + Sync {
    fn kind(&self) -> Type;
}
impl Bind for String {
    fn kind(&self) -> Type {
        Type::TEXT
    }
}
impl Bind for &str {
    fn kind(&self) -> Type {
        Type::TEXT
    }
}
impl Bind for Vec<u8> {
    fn kind(&self) -> Type {
        Type::BYTEA
    }
}
impl Bind for i64 {
    fn kind(&self) -> Type {
        Type::INT8
    }
}
impl Bind for bool {
    fn kind(&self) -> Type {
        Type::BOOL
    }
}
impl<T: Bind> Bind for &T {
    fn kind(&self) -> Type {
        (*self).kind()
    }
}

macro_rules! params {
    ($($x:expr),* $(,)?) => {[$(&$x as &dyn $crate::database::Bind),*]};
}
pub(crate) use params;

pub(crate) enum Row<'a> {
    Local(&'a rusqlite::Row<'a>),
    Server(&'a tokio_postgres::Row),
}
impl Row<'_> {
    pub(crate) fn get<I: TryInto<usize>, T: rusqlite::types::FromSql + FromSqlOwned>(
        &self,
        index: I,
    ) -> Result<T> {
        let n = index.try_into().ok().context("column index")?;
        Ok(match self {
            Self::Local(r) => r.get(n)?,
            Self::Server(r) => r.try_get(n)?,
        })
    }
}

pub(crate) trait OptionalExtension<T> {
    fn optional(self) -> Result<Option<T>>;
}
impl<T> OptionalExtension<T> for Result<T> {
    fn optional(self) -> Result<Option<T>> {
        match self {
            Ok(v) => Ok(Some(v)),
            Err(e)
                if matches!(
                    e.downcast_ref::<rusqlite::Error>(),
                    Some(rusqlite::Error::QueryReturnedNoRows)
                ) =>
            {
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }
}

pub(crate) struct Postgres {
    client: Client,
    runtime: Option<Runtime>,
    source: String,
}
impl Drop for Postgres {
    fn drop(&mut self) {
        // 最后一个 App 可能在异步线程释放。此运行时只驱动一条连接。
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}
impl Postgres {
    fn runtime(&self) -> &Runtime {
        self.runtime.as_ref().expect("connection runtime")
    }
    fn open(url: &str) -> Result<Self> {
        let mut config = url
            .parse::<Config>()
            .map_err(|_| anyhow::anyhow!("invalid OPENGIT_DATABASE_URL"))?;
        ensure!(
            config.get_dbname().is_some(),
            "a dedicated PostgreSQL database is required"
        );
        if config.get_ssl_mode() != SslMode::Disable {
            config.ssl_mode(SslMode::Require);
        }
        config.connect_timeout(Duration::from_secs(8));
        let mut roots = rustls::RootCertStore::empty();
        if let Some(file) = crate::config("DATABASE_CA") {
            use rustls::pki_types::{CertificateDer, pem::PemObject};
            for cert in CertificateDer::pem_file_iter(file)? {
                roots.add(cert?)?;
            }
        } else if config.get_ssl_mode() != SslMode::Disable {
            roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
        }
        let tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let (client, connection) = runtime.block_on(config.connect(MakeRustlsConnect::new(tls)))?;
        runtime.spawn(connection);
        runtime.block_on(client.batch_execute(
            "SET search_path TO public; SET lock_timeout='5s'; SET statement_timeout='60s'",
        ))?;
        Ok(Self {
            runtime: Some(runtime),
            client,
            source: crate::store::hash(url),
        })
    }
    fn volume(&self) -> Result<String> {
        // 空闲期间可能已断线。服务端的 statement_timeout 无法限制网络等待。
        self.runtime().block_on(async {
            tokio::time::timeout(Duration::from_secs(5), async {
                let rows = self
                    .client
                    .query("SELECT value FROM settings WHERE key='volume'", &[])
                    .await?;
                Ok(rows
                    .first()
                    .context("missing database volume")?
                    .try_get(0)?)
            })
            .await
            .context("PostgreSQL volume check timed out")?
        })
    }
    fn prepare(&self, sql: &str, params: &[&dyn Bind]) -> Result<tokio_postgres::Statement> {
        // 领域查询只使用 ? 和 ?N 占位符，参数值从不拼接进 SQL。
        let mut query = String::with_capacity(sql.len());
        let mut chars = sql.chars().peekable();
        let mut n = 0;
        while let Some(c) = chars.next() {
            if c != '?' {
                query.push(c);
                continue;
            }
            query.push('$');
            if !chars.peek().is_some_and(char::is_ascii_digit) {
                n += 1;
                query.push_str(&n.to_string());
            }
        }
        let types: Vec<_> = params.iter().map(|p| p.kind()).collect();
        Ok(self
            .runtime()
            .block_on(self.client.prepare_typed(&query, &types))?)
    }
}

pub(crate) enum Connection {
    Local(rusqlite::Connection),
    Server(Box<Postgres>),
}
pub(crate) fn postgres_url() -> Result<Option<String>> {
    let url = match (
        crate::config("DATABASE_URL"),
        crate::config("DATABASE_URL_FILE"),
    ) {
        (Some(url), None) => Some(
            url.into_string()
                .map_err(|_| anyhow::anyhow!("invalid database URL"))?,
        ),
        (None, Some(path)) => Some(fs::read_to_string(path)?.trim().to_owned()),
        (None, None) => None,
        _ => anyhow::bail!("set only one database URL source"),
    };
    match crate::config("DATABASE")
        .as_deref()
        .map(|s| s.to_string_lossy())
        .as_deref()
    {
        Some("postgres") if url.is_none() => anyhow::bail!("PostgreSQL connection required"),
        Some("sqlite") if url.is_some() => anyhow::bail!("SQLite cannot use a PostgreSQL URL"),
        None | Some("postgres" | "sqlite") => (),
        _ => anyhow::bail!("expected OPENGIT_DATABASE=sqlite or postgres"),
    }
    Ok(url)
}
// App 的 32 个执行名额限制业务事务。只缓存已成功提交的独占连接，
// 不在池锁内执行 I/O。客户端断开后已开始的阻塞事务仍执行到结束，不回放请求。
#[derive(Default)]
pub(crate) struct Connections {
    idle: std::sync::Mutex<Vec<Connection>>,
}
impl Connections {
    pub(crate) fn take(&self, root: &Path) -> Result<Connection> {
        open(root, Some(self))
    }

    pub(crate) fn put(&self, db: Connection) {
        let mut idle = self.idle.lock().unwrap();
        if idle.len() < 4 {
            idle.push(db);
        }
    }
}

pub(crate) fn connect(root: &Path) -> Result<Connection> {
    open(root, None)
}

fn open(root: &Path, pool: Option<&Connections>) -> Result<Connection> {
    let cached = || pool.and_then(|p| p.idle.lock().unwrap().pop());
    if let Some(url) = postgres_url()? {
        ensure!(
            !root.join("meta.db").try_exists()?,
            "SQLite volume configured as PostgreSQL"
        );
        let marker = root.join("postgres.id");
        // 初始化和离线恢复可能尚未写入标记，运行中的实例必须始终有标记。
        let volume = (pool.is_some() || marker.try_exists()?)
            .then(|| fs::read_to_string(marker))
            .transpose()?;
        if let Some(Connection::Server(pg)) = cached()
            && pg.source == crate::store::hash(&url)
            && let (Some(expected), Ok(actual)) = (&volume, pg.volume())
        {
            ensure!(*expected == actual, "database and data volume mismatch");
            return Ok(Connection::Server(pg));
        }
        let pg = Postgres::open(&url)?;
        if let Some(volume) = volume {
            ensure!(volume == pg.volume()?, "database and data volume mismatch");
        }
        return Ok(Connection::Server(Box::new(pg)));
    }
    ensure!(
        !root.join("postgres.id").try_exists()?,
        "PostgreSQL volume configured as SQLite"
    );
    if let Some(Connection::Local(db)) = cached() {
        return Ok(Connection::Local(db));
    }
    Connection::local(root)
}
impl Connection {
    pub(crate) fn local(root: &Path) -> Result<Self> {
        let db = rusqlite::Connection::open(root.join("meta.db"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")?;
        Ok(Self::Local(db))
    }
    pub(crate) fn postgres(&self) -> bool {
        matches!(self, Self::Server(_))
    }
    pub(crate) fn dialect<'a>(&self, sqlite: &'a str, postgres: &'a str) -> &'a str {
        if self.postgres() { postgres } else { sqlite }
    }
    pub(crate) fn execute_batch(&self, sql: &str) -> Result<()> {
        match self {
            Self::Local(db) => db.execute_batch(sql)?,
            Self::Server(p) => p.runtime().block_on(p.client.batch_execute(sql))?,
        }
        Ok(())
    }
    pub(crate) fn execute<const N: usize>(&self, sql: &str, args: [&dyn Bind; N]) -> Result<usize> {
        match self {
            Self::Local(db) => Ok(db.execute(
                sql,
                rusqlite::params_from_iter(args.iter().map(|p| *p as &dyn rusqlite::ToSql)),
            )?),
            Self::Server(p) => {
                let stmt = p.prepare(sql, &args)?;
                Ok(usize::try_from(p.runtime().block_on(p.client.execute(
                    &stmt,
                    &args.map(|p| p as &(dyn ToSql + Sync)),
                ))?)?)
            }
        }
    }
    pub(crate) fn rows<T, const N: usize>(
        &self,
        sql: &str,
        args: [&dyn Bind; N],
        mut f: impl FnMut(&Row<'_>) -> Result<T>,
    ) -> Result<Vec<T>> {
        let mut values = Vec::new();
        match self {
            Self::Local(db) => {
                let mut stmt = db.prepare(sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(
                    args.iter().map(|p| *p as &dyn rusqlite::ToSql),
                ))?;
                while let Some(row) = rows.next()? {
                    values.push(f(&Row::Local(row))?);
                }
            }
            Self::Server(p) => {
                let stmt = p.prepare(sql, &args)?;
                for row in p.runtime().block_on(
                    p.client
                        .query(&stmt, &args.map(|p| p as &(dyn ToSql + Sync))),
                )? {
                    values.push(f(&Row::Server(&row))?);
                }
            }
        }
        Ok(values)
    }
    pub(crate) fn query_row<T, const N: usize>(
        &self,
        sql: &str,
        args: [&dyn Bind; N],
        f: impl FnMut(&Row<'_>) -> Result<T>,
    ) -> Result<T> {
        self.rows(sql, args, f)?
            .into_iter()
            .next()
            .ok_or_else(|| rusqlite::Error::QueryReturnedNoRows.into())
    }
    pub(crate) fn transaction(&mut self) -> Result<Transaction<'_>> {
        self.begin(Mode::Write)
    }
    pub(crate) fn begin(&mut self, mode: Mode) -> Result<Transaction<'_>> {
        self.execute_batch(match mode {
            Mode::Read => self.dialect("BEGIN", "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"),
            Mode::Write => self.dialect(
                "BEGIN IMMEDIATE",
                "BEGIN ISOLATION LEVEL READ COMMITTED; SELECT pg_advisory_xact_lock(1330071892)",
            ),
            // 先锁住仓库和权限映射。等待后下一条语句必须能读到刚刚提交的状态。
            Mode::Repository => self.dialect(
                "BEGIN IMMEDIATE",
                "BEGIN ISOLATION LEVEL READ COMMITTED; SELECT pg_advisory_xact_lock_shared(1330071892)",
            ),
            // 索引和任务独立提交，避免扫描 Git 文件树时阻塞全局写入和任务续租。
            Mode::Search | Mode::Task => self.dialect(
                "BEGIN IMMEDIATE",
                "BEGIN ISOLATION LEVEL READ COMMITTED",
            ),
        })?;
        Ok(Transaction {
            db: self,
            done: false,
        })
    }
}
#[derive(Clone, Copy)]
pub(crate) enum Mode {
    Read,
    Write,
    Repository,
    Search,
    Task,
}
pub(crate) struct Transaction<'db> {
    db: &'db Connection,
    done: bool,
}
impl Deref for Transaction<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.db
    }
}
impl Transaction<'_> {
    // 所有单仓写在业务读取前按不可变 ID 互斥。双整数键与全局大整数键空间隔离。
    // 哈希碰撞最多让两个不同仓库相互等待，不改变授权目标。
    pub(crate) fn lock_repository(&self, id: &str) -> Result<()> {
        if self.postgres() {
            self.query_row(
                "SELECT pg_advisory_xact_lock(1330071892,hashtext(?))",
                [&id],
                |_| Ok(()),
            )?;
        }
        Ok(())
    }
    pub(crate) fn commit(mut self) -> Result<()> {
        self.db.execute_batch("COMMIT")?;
        self.done = true;
        Ok(())
    }
}
impl Drop for Transaction<'_> {
    fn drop(&mut self) {
        if !self.done {
            let _ = self.db.execute_batch("ROLLBACK");
        }
    }
}
