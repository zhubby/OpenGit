// [INPUT]: 已认证账号的平台任务提交、查询、取消和重试请求
// [OUTPUT]: 由 Rust 调度中心持久化的任务状态与执行租约摘要
// [POS]: 平台任务控制面。账号只用于鉴权、隔离和审计，执行由 Rust worker 统一负责
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::time::Duration;

const TASK_KINDS: &[&str] = &["repository-import", "maintenance.gc"];
fn valid_kind(kind: &str) -> bool {
    (1..=64).contains(&kind.len())
        && kind
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
}

fn registered_kind(kind: &str) -> bool {
    TASK_KINDS.contains(&kind)
}

/// A task claimed by the platform worker. The token prevents an old worker from
/// completing a task after its lease has been recovered by a newer worker.
#[derive(Clone, Debug)]
pub(crate) struct ClaimedTask {
    pub id: String,
    pub actor: String,
    pub kind: String,
    pub payload: String,
    pub attempts: i64,
    pub token: String,
}

const LEASE: i64 = 60;
const MAX_ATTEMPTS: i64 = 5;

fn retry_delay(attempts: i64) -> i64 {
    2_i64.saturating_pow(attempts.saturating_sub(1).clamp(0, 5) as u32)
}

/// Atomically recover expired leases and claim one queued task. The query is
/// intentionally shared by SQLite and PostgreSQL, while the surrounding write
/// transaction provides the serialization required for a single claim.
pub(crate) fn claim(c: &Ctx<'_>, kind: Option<&str>) -> R<Option<ClaimedTask>> {
    let timestamp = now();
    c.db.execute(
        "UPDATE platform_tasks SET state='queued',lease_until=0,lease_token='',updated=?,available_at=?,error='worker lease expired'
         WHERE state='running' AND lease_until>0 AND lease_until<=?",
        params![timestamp, timestamp, timestamp],
    )?;
    let row =
        c.db.query_row(
            "SELECT id,actor,kind,payload,attempts FROM platform_tasks
         WHERE state='queued' AND available_at<=? AND (?='' OR kind=?)
         ORDER BY created,id LIMIT 1",
            params![timestamp, kind.unwrap_or(""), kind.unwrap_or("")],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((task_id, actor, kind, payload, attempts)) = row else {
        return Ok(None);
    };
    let token = id();
    let changed = c.db.execute(
        "UPDATE platform_tasks SET state='running',attempts=attempts+1,updated=?,lease_until=?,lease_token=?,error=''
         WHERE id=? AND state='queued'",
        params![timestamp, timestamp.saturating_add(LEASE), token, task_id],
    )?;
    if changed != 1 {
        return Ok(None);
    }
    Ok(Some(ClaimedTask {
        id: task_id,
        actor,
        kind,
        payload,
        attempts: attempts + 1,
        token,
    }))
}

pub(crate) fn renew(c: &Ctx<'_>, task: &ClaimedTask) -> R<bool> {
    Ok(c.db.execute(
        "UPDATE platform_tasks SET updated=?,lease_until=?
         WHERE id=? AND state='running' AND lease_token=? AND lease_until>?",
        params![
            now(),
            now().saturating_add(LEASE),
            task.id,
            task.token,
            now()
        ],
    )? == 1)
}

pub(crate) fn complete(c: &Ctx<'_>, task: &ClaimedTask) -> R<bool> {
    Ok(c.db.execute(
        "UPDATE platform_tasks SET state='succeeded',updated=?,lease_until=0,lease_token='',error=''
         WHERE id=? AND state='running' AND lease_token=? AND lease_until>?",
        params![now(), task.id, task.token, now()],
    )? == 1)
}

pub(crate) fn fail(c: &Ctx<'_>, task: &ClaimedTask, error: &str) -> R<bool> {
    let error = error.chars().take(512).collect::<String>();
    let timestamp = now();
    let retry = task.attempts < MAX_ATTEMPTS;
    let state = if retry { "queued" } else { "failed" };
    let available = if retry {
        timestamp.saturating_add(retry_delay(task.attempts))
    } else {
        0
    };
    Ok(c.db.execute(
        "UPDATE platform_tasks SET state=?,updated=?,lease_until=0,lease_token='',available_at=?,error=?
         WHERE id=? AND state='running' AND lease_token=? AND lease_until>?",
        params![state, timestamp, available, error, task.id, task.token, timestamp],
    )? == 1)
}

pub(crate) fn cancelled(c: &Ctx<'_>, task: &ClaimedTask) -> R<bool> {
    Ok(c.db.query_row(
        "SELECT state='cancelled' FROM platform_tasks WHERE id=?",
        [&task.id],
        |row| row.get(0),
    )?)
}

fn require_worker(c: &Ctx<'_>) -> R<()> {
    // The control-plane methods are reserved for service credentials. A normal
    // user token must never be able to claim work or write a lease result.
    // Service tokens are repository-bound by the existing token model, so a
    // non-empty scope is expected here. Role 5 plus the service bit is the
    // trust boundary for the platform executor.
    // The in-process Rust supervisor has an empty authenticated context. RPC
    // callers must use a role-5 service token and can never reach this branch.
    ensure!(
        (c.user.is_empty() && c.token.is_empty() && !c.service)
            || (c.service && c.cap >= 5 && c.scope.is_empty()),
        denied()
    );
    Ok(())
}

pub fn claim_platform_task(c: &Ctx<'_>, input: PlatformTaskClaimRequest) -> R<PlatformTaskClaim> {
    require_worker(c)?;
    ensure!(
        input.kind.is_empty() || registered_kind(&input.kind),
        bad("invalid task kind")
    );
    Ok(
        match claim(c, (!input.kind.is_empty()).then_some(input.kind.as_str()))? {
            Some(task) => PlatformTaskClaim {
                id: task.id,
                actor: task.actor,
                kind: task.kind,
                payload: task.payload,
                attempts: task.attempts,
                lease_token: task.token,
            },
            None => PlatformTaskClaim::default(),
        },
    )
}

fn lease_task(input: &PlatformTaskLease) -> ClaimedTask {
    ClaimedTask {
        id: input.id.clone(),
        actor: String::new(),
        kind: String::new(),
        payload: String::new(),
        attempts: 0,
        token: input.lease_token.clone(),
    }
}

pub fn renew_platform_task(c: &Ctx<'_>, input: PlatformTaskLease) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    Ok(PlatformTaskMutation {
        applied: renew(c, &lease_task(&input))?,
    })
}

pub fn complete_platform_task(c: &Ctx<'_>, input: PlatformTaskLease) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    Ok(PlatformTaskMutation {
        applied: complete(c, &lease_task(&input))?,
    })
}

pub fn fail_platform_task(c: &Ctx<'_>, input: PlatformTaskFailure) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    Ok(PlatformTaskMutation {
        applied: fail(
            c,
            &lease_task(&PlatformTaskLease {
                id: input.id,
                lease_token: input.lease_token,
            }),
            &input.error,
        )?,
    })
}

pub fn is_platform_task_cancelled(
    c: &Ctx<'_>,
    input: PlatformTaskLease,
) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    Ok(PlatformTaskMutation {
        applied: cancelled(c, &lease_task(&input))?,
    })
}

pub(crate) async fn task_poll_delay() {
    tokio::time::sleep(Duration::from_secs(1)).await;
}

fn task(row: &Row<'_>) -> R<PlatformTask> {
    Ok(PlatformTask {
        id: row.get(0)?,
        kind: row.get(1)?,
        // 任务参数是调度器内部数据。客户端只拿到状态和错误摘要，避免把会话或凭证
        // 通过任务查询接口回显给提交者。
        payload: String::new(),
        state: row.get(3)?,
        attempts: row.get(4)?,
        created: row.get(5)?,
        updated: row.get(6)?,
        lease_until: row.get(7)?,
        error: row.get(8)?,
    })
}

fn load(c: &Ctx<'_>, id: &str) -> R<PlatformTask> {
    ensure!(!id.is_empty() && id.len() <= 64, bad("invalid task id"));
    c.db.query_row(
        "SELECT id,kind,payload,state,attempts,created,updated,lease_until,error
         FROM platform_tasks WHERE id=? AND actor=?",
        params![id, c.user],
        task,
    )
}

pub fn submit_platform_task(c: &Ctx<'_>, input: PlatformTaskSubmit) -> R<PlatformTask> {
    ensure!(!c.user.is_empty(), denied());
    ensure!(
        valid_kind(&input.kind) && registered_kind(&input.kind),
        bad("invalid task kind")
    );
    ensure!(input.kind == "repository-import" || c.admin, denied());
    if !input.task_id.is_empty() {
        ensure!(
            input.task_id.len() == 32 && input.task_id.bytes().all(|b| b.is_ascii_hexdigit()),
            bad("invalid task id")
        );
    }
    ensure!(
        input.payload.len() <= 1024 * 1024,
        bad("task payload too large")
    );
    ensure!(
        input.request_key.len() <= 128,
        bad("invalid task request key")
    );
    if !input.request_key.is_empty() {
        let existing =
            c.db.query_row(
                "SELECT id,kind,payload,state,attempts,created,updated,lease_until,error
                 FROM platform_tasks WHERE actor=? AND kind=? AND request_key=?",
                params![c.user, input.kind, input.request_key],
                |row| Ok((task(row)?, row.get::<_, String>(2)?)),
            )
            .optional()?;
        if let Some((existing, payload)) = existing {
            ensure!(payload == input.payload, stale());
            return Ok(existing);
        }
    }
    let id = if input.task_id.is_empty() {
        id()
    } else {
        input.task_id
    };
    let timestamp = now();
    c.db.execute(
        "INSERT INTO platform_tasks
         (id,actor,kind,payload,request_key,state,attempts,created,updated,lease_until,available_at,error)
         VALUES(?,?,?,?,?,'queued',0,?,?,0,?,'')",
        params![
            id,
            c.user,
            input.kind,
            input.payload,
            input.request_key,
            timestamp,
            timestamp,
            timestamp
        ],
    )?;
    c.access_log(&format!("task.submitted/{id}"), "")?;
    load(c, &id)
}

pub fn get_platform_task(c: &Ctx<'_>, input: PlatformTaskKey) -> R<PlatformTask> {
    load(c, &input.id)
}

pub fn list_platform_tasks(c: &Ctx<'_>, input: PlatformTaskQuery) -> R<PlatformTasks> {
    ensure!(input.after.len() <= 64, bad("invalid task cursor"));
    ensure!(
        input.kind.is_empty() || (valid_kind(&input.kind) && registered_kind(&input.kind)),
        bad("invalid task kind")
    );
    let mut out = PlatformTasks::default();
    let size = limit(input.limit);
    let rows = c.db.rows(
        "SELECT id,kind,payload,state,attempts,created,updated,lease_until,error
         FROM platform_tasks
         WHERE actor=? AND (?='' OR kind=?) AND (?='' OR id>?)
         ORDER BY id LIMIT ?",
        params![
            c.user,
            input.kind,
            input.kind,
            input.after,
            input.after,
            size
        ],
        task,
    )?;
    out.tasks = rows;
    Ok(out)
}

pub fn cancel_platform_task(c: &Ctx<'_>, input: PlatformTaskKey) -> R<PlatformTask> {
    let current = load(c, &input.id)?;
    if matches!(current.state.as_str(), "queued" | "running") {
        c.db.execute(
            "UPDATE platform_tasks SET state='cancelled',updated=?,lease_until=0,lease_token='',available_at=0,error='cancelled'
             WHERE id=? AND actor=? AND state IN ('queued','running')",
            params![now(), input.id, c.user],
        )?;
        c.access_log(&format!("task.cancelled/{}", input.id), "")?;
    }
    load(c, &input.id)
}

pub fn retry_platform_task(c: &Ctx<'_>, input: PlatformTaskKey) -> R<PlatformTask> {
    let current = load(c, &input.id)?;
    ensure!(
        matches!(current.state.as_str(), "failed" | "cancelled"),
        stale()
    );
    c.db.execute(
        "UPDATE platform_tasks SET state='queued',updated=?,lease_until=0,lease_token='',available_at=0,error=''
         WHERE id=? AND actor=? AND state IN ('failed','cancelled')",
        params![now(), input.id, c.user],
    )?;
    c.access_log(&format!("task.retried/{}", input.id), "")?;
    load(c, &input.id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[test]
    fn task_kind_is_strictly_platform_scoped() {
        assert!(valid_kind("repository-import"));
        assert!(valid_kind("maintenance.gc"));
        assert!(!valid_kind("RepositoryImport"));
        assert!(!valid_kind("repository import"));
        assert!(!valid_kind(""));
        assert!(!registered_kind("unknown"));
    }

    #[test]
    fn claim_renew_complete_and_recover_expired_lease() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated)
             VALUES(?,?,?,?,?,?,?,?)",
            params![
                "task-1",
                "alice",
                "maintenance.gc",
                "{}",
                "queued",
                0i64,
                now(),
                now()
            ],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: "alice".into(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let task = claim(&c, None)?.expect("queued task must be claimed");
        assert_eq!(task.id, "task-1");
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"task-1"],
                |r| r.get::<_, String>(0)
            )?,
            "running"
        );
        assert!(renew(&c, &task)?);
        assert!(complete(&c, &task)?);
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"task-1"],
                |r| r.get::<_, String>(0)
            )?,
            "succeeded"
        );

        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params!["task-2", "alice", "maintenance.gc", "{}", "running", 1i64, now(), now(), now() - 1, "old"],
        )?;
        let recovered = claim(&c, None)?.expect("expired task must be recovered");
        assert_eq!(recovered.id, "task-2");
        assert_eq!(recovered.attempts, 2);
        Ok(())
    }

    #[test]
    fn claim_kind_filter_keeps_domain_workers_separate() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        for (task_id, kind) in [("import", "repository-import"), ("gc", "maintenance.gc")] {
            db.execute(
                "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated)
                 VALUES(?,?,?,?,?,?,?,?)",
                params![task_id, "alice", kind, "{}", "queued", 0i64, now(), now()],
            )?;
        }
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let task = claim(&c, Some("maintenance.gc"))?.expect("maintenance task must be claimed");
        assert_eq!(task.kind, "maintenance.gc");
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"import"],
                |row| row.get::<_, String>(0)
            )?,
            "queued"
        );
        Ok(())
    }

    #[test]
    fn failure_backoff_and_fencing_protect_the_current_lease() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                "retry-task",
                "alice",
                "maintenance.gc",
                "{}",
                "running",
                1i64,
                now(),
                now(),
                now() + 60,
                "current"
            ],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let stale_task = ClaimedTask {
            id: "retry-task".into(),
            actor: String::new(),
            kind: String::new(),
            payload: String::new(),
            attempts: 1,
            token: "stale".into(),
        };
        assert!(!complete(&c, &stale_task)?);
        let current = ClaimedTask {
            token: "current".into(),
            ..stale_task
        };
        assert!(fail(&c, &current, "temporary")?);
        let (state, available): (String, i64) = db.query_row(
            "SELECT state,available_at FROM platform_tasks WHERE id=?",
            [&"retry-task"],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(state, "queued");
        assert!(available >= now() + 1);

        db.execute(
            "UPDATE platform_tasks SET state='running',attempts=5,lease_until=?,lease_token=? WHERE id=?",
            params![now() + 60, "final", "retry-task"],
        )?;
        let final_task = ClaimedTask {
            token: "final".into(),
            attempts: 5,
            ..current
        };
        assert!(fail(&c, &final_task, "permanent")?);
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"retry-task"],
                |row| row.get::<_, String>(0)
            )?,
            "failed"
        );
        Ok(())
    }

    #[test]
    fn cancellation_fences_old_worker_writeback() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        db.execute(
            "INSERT INTO platform_tasks(id,actor,kind,payload,state,attempts,created,updated,lease_until,lease_token)
             VALUES(?,?,?,?,?,?,?,?,?,?)",
            params![
                "cancel-task",
                "alice",
                "repository-import",
                "{}",
                "running",
                1i64,
                now(),
                now(),
                now() + 60,
                "old"
            ],
        )?;
        db.execute(
            "UPDATE platform_tasks SET state='cancelled',lease_until=0,lease_token='' WHERE id=?",
            [&"cancel-task"],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: String::new(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let old = ClaimedTask {
            id: "cancel-task".into(),
            actor: String::new(),
            kind: String::new(),
            payload: String::new(),
            attempts: 1,
            token: "old".into(),
        };
        assert!(cancelled(&c, &old)?);
        assert!(!complete(&c, &old)?);
        assert_eq!(
            db.query_row(
                "SELECT state FROM platform_tasks WHERE id=?",
                [&"cancel-task"],
                |row| row.get::<_, String>(0)
            )?,
            "cancelled"
        );
        Ok(())
    }

    #[test]
    fn maintenance_submission_requires_instance_admin() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute(
            "INSERT INTO principals(name,kind) VALUES(?, 'user')",
            [&"alice"],
        )?;
        let c = Ctx {
            db: &db,
            root: root.path(),
            user: "alice".into(),
            admin: false,
            scope: String::new(),
            permissions: Vec::new(),
            cap: 0,
            token: String::new(),
            service: false,
            resource: RefCell::new(String::new()),
            leases: RefCell::new(Vec::new()),
            journal: RefCell::new(String::new()),
            webhook_queued: Cell::new(false),
            app: None,
        };
        let error = submit_platform_task(
            &c,
            PlatformTaskSubmit {
                kind: "maintenance.gc".into(),
                payload: "{}".into(),
                request_key: String::new(),
                task_id: String::new(),
            },
        )
        .expect_err("ordinary users cannot enqueue maintenance");
        assert!(
            error
                .downcast_ref::<Status>()
                .is_some_and(|s| s.code() == tonic::Code::PermissionDenied)
        );
        Ok(())
    }
}
