// [INPUT]: 管理员令牌或在线更新的巡检与回收周期、仓库登记表、对象库和流式访问记录与在线磁盘预留
// [OUTPUT]: 快照任务互斥、逐仓校验与可选回收、事务外校验自定义目录与 S3 资源、维护审计和最近一次报告
// [POS]: 实例后台任务托管定时巡检，与手动维护互斥，逐仓取得写事务和独占访问权，故障不跨仓传播
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{collaboration, lfs, maintenance, store::*};
use std::{collections::HashMap, sync::Mutex};
use tokio::{sync::Semaphore, time::Instant};

pub(crate) struct Upkeep {
    pub worker: Arc<Semaphore>,
    pub backup: Arc<Semaphore>,
    // 正数是活跃访问者数量，零表示维护独占。空闲仓库无条目。
    users: Mutex<HashMap<String, usize>>,
}

impl Upkeep {
    pub(crate) fn new() -> Self {
        Self {
            worker: Arc::new(Semaphore::new(1)),
            backup: Arc::new(Semaphore::new(1)),
            users: Mutex::default(),
        }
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
    let mut tx = db.transaction()?;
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
    let remote = crate::object_storage::batch(&app.root, &tx, repo)?;
    if !remote.is_empty() {
        // 网络读取期间仅保留本仓独占租约，校验通过后才允许回收。
        tx.commit()?;
        remote.run(None)?;
        tx = db.transaction()?;
        remote.unchanged(&tx, repo)?;
    }
    maintenance::verify_one(&app.root, &tx, &r)?;
    if gc {
        *reason = "space";
        app.check_space(&dir, maintenance::size(&dir.join("objects"))?.try_into()?)?;
        *reason = "gc";
        collaboration::expire(&tx, repo, &dir)?;
        opengit_git_storage::gc(&dir)?;
        lfs::gc(&tx, repo, &dir)?;
        maintenance::verify_one(&app.root, &tx, &r)?;
    }
    *reason = "database";
    tx.commit()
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

#[derive(Default)]
struct Schedule {
    interval: Duration,
    next: Option<Instant>,
}

impl Schedule {
    fn configure(&mut self, seconds: Option<u32>, now: Instant) {
        let interval = Duration::from_secs(seconds.unwrap_or_default().into());
        if self.interval != interval {
            self.interval = interval;
            self.restart(now);
        }
    }

    fn restart(&mut self, now: Instant) {
        self.next = (!self.interval.is_zero()).then(|| now + self.interval);
    }

    async fn wait(&self) {
        match self.next {
            Some(next) => tokio::time::sleep_until(next).await,
            None => std::future::pending().await,
        }
    }
}

impl App {
    pub(crate) async fn maintain(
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

    /// 启用或改期后等待完整间隔。未变更的计划保持原定时间，在途任务继续串行执行。
    pub(crate) async fn process_maintenance(self) {
        let mut updates = self.stream_limits.watch_settings();
        let mut verify = Schedule::default();
        let mut collect = Schedule::default();
        loop {
            let settings = *updates.borrow_and_update();
            let now = Instant::now();
            verify.configure(settings.verify_interval_seconds, now);
            collect.configure(settings.gc_interval_seconds, now);
            let gc = tokio::select! {
                biased;
                changed = updates.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    continue;
                }
                _ = verify.wait() => false,
                _ = collect.wait() => true,
            };
            if let Err(error) = self
                .maintain(
                    None,
                    MaintenanceRequest {
                        gc,
                        repo: String::new(),
                    },
                )
                .await
            {
                eprintln!("scheduled maintenance: {error}");
            }
            let completed = if gc { &mut collect } else { &mut verify };
            completed.restart(Instant::now());
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_only_resets_when_its_interval_changes_or_a_run_finishes() {
        let mut schedule = Schedule::default();
        let start = Instant::now();
        let later = start + Duration::from_secs(3);
        schedule.configure(Some(0), start);
        assert_eq!(schedule.next, None);
        schedule.configure(Some(10), start);
        schedule.configure(Some(10), later);
        assert_eq!(schedule.next, Some(start + Duration::from_secs(10)));
        schedule.configure(Some(5), later);
        assert_eq!(schedule.next, Some(later + Duration::from_secs(5)));
        let finished = later + Duration::from_secs(7);
        schedule.restart(finished);
        assert_eq!(schedule.next, Some(finished + Duration::from_secs(5)));
        schedule.configure(Some(0), finished);
        assert_eq!(schedule.next, None);
    }
}
