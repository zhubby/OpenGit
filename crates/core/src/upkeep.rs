// [INPUT]: 管理员令牌或实例巡检计划、仓库登记表、对象库和流式访问记录
// [OUTPUT]: 快照任务互斥、逐仓校验与可选回收、维护审计和最近一次报告
// [POS]: 一个实例同时只运行一轮，逐仓取得写事务和独占访问权，故障不跨仓传播
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{collaboration, lfs, maintenance, security, store::*};
use std::{collections::HashMap, sync::Mutex, time::Instant};
use tokio::sync::Semaphore;

pub(crate) struct Upkeep {
    pub verify: u64,
    pub gc: u64,
    pub worker: Arc<Semaphore>,
    pub backup: Arc<Semaphore>,
    // 正数是活跃访问者数量，零表示维护独占。空闲仓库无条目。
    users: Mutex<HashMap<String, usize>>,
}

fn interval(key: &str) -> R<u64> {
    match crate::config(key) {
        None => Ok(0),
        Some(value) => value
            .to_string_lossy()
            .parse::<u64>()
            .ok()
            .filter(|v| *v <= 365 * 86400)
            .ok_or_else(|| anyhow::anyhow!("OPENGIT_{key} must be 0..31536000 seconds")),
    }
}

impl Upkeep {
    pub(crate) fn new() -> R<Self> {
        Ok(Self {
            verify: interval("VERIFY_INTERVAL_SECONDS")?,
            gc: interval("GC_INTERVAL_SECONDS")?,
            worker: Arc::new(Semaphore::new(1)),
            backup: Arc::new(Semaphore::new(1)),
            users: Mutex::default(),
        })
    }

    pub(crate) fn access(self: &Arc<Self>, repo: &str) -> R<Lease> {
        let mut users = self.users.lock().map_err(|_| full())?;
        ensure!(
            users.get(repo) != Some(&0),
            Status::unavailable("repository under maintenance")
        );
        *users.entry(repo.into()).or_default() += 1;
        Ok(Lease {
            upkeep: self.clone(),
            repo: repo.into(),
        })
    }

    fn exclusive(self: &Arc<Self>, repo: &str) -> R<Option<Lease>> {
        let mut users = self.users.lock().map_err(|_| full())?;
        if users.contains_key(repo) {
            return Ok(None);
        }
        users.insert(repo.into(), 0);
        Ok(Some(Lease {
            upkeep: self.clone(),
            repo: repo.into(),
        }))
    }
}

pub(crate) struct Lease {
    upkeep: Arc<Upkeep>,
    repo: String,
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut users = self.upkeep.users.lock().unwrap();
        let count = users.get_mut(&self.repo).unwrap();
        if *count <= 1 {
            users.remove(&self.repo);
        } else {
            *count -= 1;
        }
    }
}

impl Ctx<'_> {
    pub(crate) fn protect(&self, repo: &str) -> R<()> {
        if let Some(app) = self.app {
            self.leases.borrow_mut().push(app.upkeep.access(repo)?);
        }
        Ok(())
    }
}

fn key(gc: bool) -> &'static str {
    if gc {
        "maintenance/gc"
    } else {
        "maintenance/verify"
    }
}

pub(crate) fn last(db: &Connection, gc: bool) -> R<Option<MaintenanceReport>> {
    db.query_row(
        "SELECT value FROM settings WHERE key=?",
        [&key(gc)],
        |row| Ok(decode(&row.get::<_, String>(0)?)?),
    )
    .optional()
}

fn event(db: &Connection, report: &MaintenanceReport, action: &str) -> R<()> {
    db.execute(
        "INSERT INTO events(repo,actor,action,detail,number,created) VALUES('',?,?,?,0,?)",
        params![report.actor, action, encode(report)?, now()],
    )?;
    Ok(())
}

// 只对仍登记的独立仓库动手。拒绝任何符号链接，防止维护越过仓库边界。
fn check_tree(root: &Path) -> R<()> {
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        ensure!(
            fs::symlink_metadata(&dir)?.is_dir(),
            "expected repository directory"
        );
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                dirs.push(entry.path());
            } else {
                ensure!(kind.is_file(), "unexpected repository entry");
            }
        }
    }
    Ok(())
}

fn one(app: &App, db: &mut Connection, repo: &str, gc: bool, reason: &mut &'static str) -> R<()> {
    let tx = db.transaction()?;
    let Some(_lease) = app.upkeep.exclusive(repo)? else {
        *reason = "busy";
        anyhow::bail!("repository in use")
    };
    *reason = "verify";
    ensure!(
        repo.len() == 32 && repo.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid repository id"
    );
    if app.root.join("pending").join(repo).try_exists()? {
        *reason = "pending";
        anyhow::bail!("unresolved write")
    }
    let body: String = tx.query_row("SELECT body FROM repos WHERE id=?", [&repo], |r| r.get(0))?;
    let r: Repository = decode(&body)?;
    ensure!(r.id == repo, "repository identity mismatch");
    let repos = app.root.join("repos");
    ensure!(
        fs::symlink_metadata(&repos)?.is_dir(),
        "expected repository root"
    );
    let dir = repos.join(repo);
    check_tree(&dir)?;
    maintenance::verify_one(&app.root, &tx, &r)?;
    if gc {
        *reason = "space";
        security::space(&dir, maintenance::size(&dir.join("objects"))?.try_into()?)?;
        *reason = "gc";
        collaboration::expire(&tx, repo, &dir)?;
        opengit_git_storage::gc(&dir)?;
        lfs::gc(&tx, repo, &dir)?;
        maintenance::verify_one(&app.root, &tx, &r)?;
    }
    *reason = "database";
    tx.commit()?;
    Ok(())
}

fn process(app: &App, mut report: MaintenanceReport) -> R<MaintenanceReport> {
    let start = Instant::now();
    let mut db = connect(&app.root)?;
    let ids = if report.repo.is_empty() {
        list(&db, "SELECT id FROM repos ORDER BY rowid", [], |row| {
            row.get::<_, String>(0)
        })?
    } else {
        vec![report.repo.clone()]
    };
    for repo in ids {
        let mut reason = "database";
        match one(app, &mut db, &repo, report.gc, &mut reason) {
            Ok(()) => report.completed += 1,
            Err(e) => {
                eprintln!("maintenance {} repo {repo:?} {reason}: {e:#}", report.id);
                if matches!(reason, "busy" | "pending") {
                    report.skipped += 1;
                } else {
                    report.failed += 1;
                }
                if report.issues.len() < 100 {
                    report.issues.push(MaintenanceIssue {
                        repo,
                        reason: reason.into(),
                    });
                } else {
                    report.truncated = true;
                }
            }
        }
    }
    report.finished = now();
    report.elapsed_millis = start.elapsed().as_millis() as u64;
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key(report.gc),encode(&report)?],
    )?;
    event(&tx, &report, "maintenance.finished")?;
    tx.commit()?;
    Ok(report)
}

impl App {
    async fn maintain(
        &self,
        digest: Option<String>,
        input: MaintenanceRequest,
    ) -> Result<MaintenanceReport, Status> {
        let app = self.clone();
        let scheduled = digest.is_none();
        let (permit, report) = self
            .run(digest.unwrap_or_default(), move |c| {
                ensure!(scheduled || c.admin, denied());
                let permit = app
                    .upkeep
                    .worker
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| blocked("maintenance already running"))?;
                let repo = if input.repo.is_empty() {
                    String::new()
                } else {
                    c.db.query_row(
                        "SELECT id FROM repos WHERE id=?1 OR owner||'/'||name=?1",
                        [&input.repo.to_ascii_lowercase()],
                        |row| row.get(0),
                    )?
                };
                let actor = if scheduled {
                    "scheduler".to_string()
                } else {
                    c.user.clone()
                };
                let report = MaintenanceReport {
                    id: id(),
                    actor,
                    repo,
                    gc: input.gc,
                    started: now(),
                    scheduled,
                    ..Default::default()
                };
                event(c.db, &report, "maintenance.started")?;
                Ok((permit, report))
            })
            .await?;
        let app = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            process(&app, report)
        })
        .await
        .map_err(|_| Status::internal("maintenance worker aborted"))?
        .map_err(status)
    }

    /// 启动已配置的后台任务。首轮等待完整间隔，定时巡检与 GC 逐轮串行执行。
    pub fn schedule_maintenance(&self) {
        let verify = self.upkeep.verify;
        let gc = self.upkeep.gc;
        if verify == 0 && gc == 0 {
            return;
        }
        let app = self.clone();
        tokio::spawn(async move {
            let mut jobs = [(false, verify), (true, gc)]
                .into_iter()
                .filter(|(_, seconds)| *seconds > 0)
                .map(|(gc, seconds)| {
                    (
                        gc,
                        Duration::from_secs(seconds),
                        Instant::now() + Duration::from_secs(seconds),
                    )
                })
                .collect::<Vec<_>>();
            while let Some((gc, interval, next)) = jobs.iter_mut().min_by_key(|job| job.2) {
                tokio::time::sleep(next.saturating_duration_since(Instant::now())).await;
                if let Err(error) = app
                    .maintain(
                        None,
                        MaintenanceRequest {
                            gc: *gc,
                            repo: String::new(),
                        },
                    )
                    .await
                {
                    eprintln!("scheduled maintenance: {error}");
                }
                *next = Instant::now() + *interval;
            }
        });
    }
}

pub(crate) async fn run(
    app: &App,
    req: Request<MaintenanceRequest>,
) -> Result<Response<MaintenanceReport>, Status> {
    app.peer(&req)?;
    let digest = bearer(&req)?;
    if req.metadata().get("idempotency-key").is_some() {
        return Err(Status::invalid_argument("unsupported idempotency key"));
    }
    app.maintain(Some(digest), req.into_inner())
        .await
        .map(Response::new)
}
