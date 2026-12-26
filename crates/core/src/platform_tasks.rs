// [INPUT]: 已认证账号的平台任务提交、查询、取消和重试请求
// [OUTPUT]: 由 Rust 调度中心持久化的任务状态、搜索索引重建任务、互斥领取与执行租约摘要
// [POS]: 平台任务控制面。账号只用于鉴权、隔离和审计，执行由 Rust worker 统一负责
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::platform_task_policy::{self, Submitter, TaskPolicy};
use crate::store::*;
use std::time::Duration;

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

fn registered_policy(kind: &str) -> R<&'static TaskPolicy> {
    platform_task_policy::policy(kind).ok_or_else(|| bad("invalid task kind"))
}

fn valid_kind(kind: &str) -> bool {
    platform_task_policy::valid_kind(kind)
}

fn registered_kind(kind: &str) -> bool {
    platform_task_policy::registered(kind)
}

fn recover_expired(c: &Ctx<'_>, timestamp: i64) -> R<()> {
    for policy in platform_task_policy::all() {
        c.db.execute(
            "UPDATE platform_tasks SET state='failed',lease_until=0,lease_token='',updated=?,available_at=0,error='maximum attempts exceeded after worker lease expired'
             WHERE kind=? AND state='running' AND attempts>=? AND lease_until>0 AND lease_until<=?",
            params![timestamp, policy.kind, policy.max_attempts, timestamp],
        )?;
        c.db.execute(
            "UPDATE platform_tasks SET state='queued',lease_until=0,lease_token='',updated=?,available_at=?,error='worker lease expired'
             WHERE kind=? AND state='running' AND attempts<? AND lease_until>0 AND lease_until<=?",
            params![
                timestamp,
                timestamp,
                policy.kind,
                policy.max_attempts,
                timestamp
            ],
        )?;
        c.db.execute(
            "UPDATE platform_tasks SET state='failed',updated=?,available_at=0,error='maximum attempts exceeded'
             WHERE kind=? AND state='queued' AND attempts>=?",
            params![timestamp, policy.kind, policy.max_attempts],
        )?;
    }
    Ok(())
}

fn has_capacity(c: &Ctx<'_>, policy: TaskPolicy) -> R<bool> {
    let Some(limit) = policy.max_concurrency else {
        return Ok(true);
    };
    let running: i64 = c.db.query_row(
        "SELECT COUNT(*) FROM platform_tasks WHERE kind=? AND state='running'",
        [&policy.kind],
        |row| row.get(0),
    )?;
    Ok(running < limit)
}

fn candidate(c: &Ctx<'_>, policy: TaskPolicy, timestamp: i64) -> R<Option<(ClaimedTask, i64)>> {
    if !has_capacity(c, policy)? {
        return Ok(None);
    }
    c.db.query_row(
        "SELECT id,actor,kind,payload,attempts,created FROM platform_tasks
         WHERE state='queued' AND kind=? AND attempts<? AND available_at<=?
         ORDER BY created,id LIMIT 1",
        params![policy.kind, policy.max_attempts, timestamp],
        |r| {
            Ok((
                ClaimedTask {
                    id: r.get(0)?,
                    actor: r.get(1)?,
                    kind: r.get(2)?,
                    payload: r.get(3)?,
                    attempts: r.get::<_, i64>(4)? + 1,
                    token: String::new(),
                },
                r.get(5)?,
            ))
        },
    )
    .optional()
}

fn next_candidate(c: &Ctx<'_>, kind: Option<&str>, timestamp: i64) -> R<Option<ClaimedTask>> {
    if let Some(kind) = kind {
        let policy = registered_policy(kind)?;
        return Ok(candidate(c, *policy, timestamp)?.map(|(task, _)| task));
    }
    let mut selected = None;
    for policy in platform_task_policy::all() {
        if let Some((task, created)) = candidate(c, *policy, timestamp)?
            && selected
                .as_ref()
                .is_none_or(|(current, current_created): &(ClaimedTask, i64)| {
                    (created, task.id.as_str()) < (*current_created, current.id.as_str())
                })
        {
            selected = Some((task, created));
        }
    }
    Ok(selected.map(|(task, _)| task))
}

/// Atomically recover expired leases and claim one queued task. The query is
/// intentionally shared by SQLite and PostgreSQL, while the surrounding write
/// transaction provides the serialization required for a single claim.
pub(crate) fn claim(c: &Ctx<'_>, kind: Option<&str>) -> R<Option<ClaimedTask>> {
    // 内置 worker 和 gRPC 共享领取锁，避免并发检查容量后分别取走两个任务。
    if c.db.postgres() {
        c.db.execute_batch("SELECT pg_advisory_xact_lock(1330071894)")?;
    }
    let timestamp = now();
    // An expired lease consumes the attempt that originally claimed it. Once
    // that attempt was the fifth one, recovery must finish the task instead of
    // putting it back into the queue for a sixth execution.
    recover_expired(c, timestamp)?;
    let Some(mut task) = next_candidate(c, kind, timestamp)? else {
        return Ok(None);
    };
    let token = id();
    let changed = c.db.execute(
        "UPDATE platform_tasks SET state='running',attempts=attempts+1,updated=?,lease_until=?,lease_token=?,error=''
         WHERE id=? AND state='queued'",
        params![
            timestamp,
            timestamp.saturating_add(registered_policy(&task.kind)?.lease_seconds),
            token,
            task.id
        ],
    )?;
    if changed != 1 {
        return Ok(None);
    }
    task.token = token;
    Ok(Some(task))
}

pub(crate) fn renew(c: &Ctx<'_>, task: &ClaimedTask) -> R<bool> {
    let policy = registered_policy(&task.kind)?;
    Ok(c.db.execute(
        "UPDATE platform_tasks SET updated=?,lease_until=?
         WHERE id=? AND state='running' AND lease_token=? AND lease_until>?",
        params![
            now(),
            now().saturating_add(policy.lease_seconds),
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
    let policy = registered_policy(&task.kind)?;
    let error = error.chars().take(512).collect::<String>();
    let timestamp = now();
    let retry = task.attempts < policy.max_attempts;
    let state = if retry { "queued" } else { "failed" };
    let available = if retry {
        timestamp.saturating_add(policy.retry_delay(task.attempts))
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
    c.db.query_row(
        "SELECT state='cancelled' FROM platform_tasks WHERE id=?",
        [&task.id],
        |row| row.get(0),
    )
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

fn lease_task(c: &Ctx<'_>, input: &PlatformTaskLease) -> R<ClaimedTask> {
    c.db.query_row(
        "SELECT id,actor,kind,payload,attempts FROM platform_tasks WHERE id=?",
        [&input.id],
        |row| {
            Ok(ClaimedTask {
                id: row.get(0)?,
                actor: row.get(1)?,
                kind: row.get(2)?,
                payload: row.get(3)?,
                attempts: row.get(4)?,
                token: input.lease_token.clone(),
            })
        },
    )
}

pub fn renew_platform_task(c: &Ctx<'_>, input: PlatformTaskLease) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    Ok(PlatformTaskMutation {
        applied: renew(c, &lease_task(c, &input)?)?,
    })
}

/// Return a claim to the durable queue when the Web execution adapter cannot
/// admit it locally. The fenced update does not consume an attempt.
pub fn release_platform_task(c: &Ctx<'_>, input: PlatformTaskLease) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    let changed = c.db.execute(
        "UPDATE platform_tasks SET state='queued',attempts=CASE WHEN attempts>0 THEN attempts-1 ELSE 0 END,
         updated=?,lease_until=0,lease_token='',available_at=0,error=''
         WHERE id=? AND state='running' AND lease_token=? AND lease_until>?",
        params![now(), input.id, input.lease_token, now()],
    )?;
    Ok(PlatformTaskMutation {
        applied: changed == 1,
    })
}

pub fn complete_platform_task(c: &Ctx<'_>, input: PlatformTaskLease) -> R<PlatformTaskMutation> {
    require_worker(c)?;
    ensure!(
        !input.id.is_empty() && !input.lease_token.is_empty(),
        bad("invalid task lease")
    );
    Ok(PlatformTaskMutation {
        applied: complete(c, &lease_task(c, &input)?)?,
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
            &lease_task(
                c,
                &PlatformTaskLease {
                    id: input.id,
                    lease_token: input.lease_token,
                },
            )?,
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
        applied: cancelled(c, &lease_task(c, &input)?)?,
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
    let policy = registered_policy(&input.kind)?;
    ensure!(
        matches!(policy.submitter, Submitter::User) || c.admin,
        denied()
    );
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

fn enqueue_search_index_request(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    request_key: &str,
    refresh_succeeded: bool,
) -> R<()> {
    ensure!(
        !revision.is_empty() && crate::git::oid(revision),
        bad("index revision")
    );
    let payload = encode(&serde_json::json!({
        "repo": repo.id,
        "revision": revision,
        "full": false
    }))?;
    let timestamp = now();
    if let Some(state) =
        c.db.query_row(
            "SELECT state FROM platform_tasks WHERE actor=? AND kind=? AND request_key=?",
            params![c.user, "search.index", request_key],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    {
        if matches!(state.as_str(), "failed" | "cancelled")
            || (refresh_succeeded && state == "succeeded")
        {
            c.db.execute(
                "UPDATE platform_tasks SET payload=?,state='queued',attempts=0,updated=?,available_at=?,lease_until=0,lease_token='',error='' WHERE actor=? AND kind=? AND request_key=?",
                params![payload, timestamp, timestamp, c.user, "search.index", request_key],
            )?;
        }
        return Ok(());
    }
    c.db.execute(
        "INSERT INTO platform_tasks
         (id,actor,kind,payload,request_key,state,attempts,created,updated,lease_until,available_at,error)
         VALUES(?,?,?,?,?,'queued',0,?,?,0,?,'')",
        params![
            id(),
            c.user,
            "search.index",
            payload,
            request_key,
            timestamp,
            timestamp,
            timestamp,
        ],
    )?;
    Ok(())
}

/// Queue an index build from the same transaction as a successful ref event.
/// The request key makes repeated push recovery and duplicate event handling idempotent.
pub(crate) fn enqueue_search_index(c: &Ctx<'_>, repo: &Repository, revision: &str) -> R<()> {
    let request_key = format!("{}:{}", repo.id, revision);
    enqueue_search_index_request(c, repo, revision, &request_key, false)
}

/// Queue the current default-branch revision after a non-Git repository write.
/// Empty repositories have no revision yet and can wait for their first push.
pub(crate) fn enqueue_current_search_index(c: &Ctx<'_>, repo: &Repository, event_id: i64) -> R<()> {
    let revision = crate::git::resolve(
        &crate::git::path(c, repo),
        &format!("refs/heads/{}", repo.branch),
    )
    .ok();
    if let Some(revision) = revision {
        // c.event() has already appended the current write event in this
        // transaction. Binding the task to that monotonic ID keeps a metadata
        // write that races with a running build from being coalesced away.
        let request_key = format!("metadata:{}:{}:{}", repo.id, revision, event_id);
        enqueue_search_index_request(c, repo, &revision, &request_key, true)?;
    }
    Ok(())
}

/// Queue an explicit full rebuild. Unlike the write-event queue, this always
/// creates a new task even when the requested revision is already ready.
pub(crate) fn enqueue_search_index_rebuild(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
) -> R<String> {
    ensure!(
        !revision.is_empty() && crate::git::oid(revision),
        bad("index revision")
    );
    let task_id = id();
    let payload = encode(&serde_json::json!({
        "repo": repo.id,
        "revision": revision,
        "full": true
    }))?;
    let timestamp = now();
    c.db.execute(
        "INSERT INTO platform_tasks
         (id,actor,kind,payload,request_key,state,attempts,created,updated,lease_until,available_at,error)
         VALUES(?,?,?,?,?,'queued',0,?,?,0,?,'')",
        params![
            task_id,
            c.user,
            "search.index",
            payload,
            format!("rebuild:{}:{}:{}", repo.id, revision, task_id),
            timestamp,
            timestamp,
            timestamp,
        ],
    )?;
    c.access_log(&format!("search.index.rebuild/{}", repo.id), "")?;
    Ok(task_id)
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
        "UPDATE platform_tasks SET state='queued',updated=?,lease_until=0,lease_token='',available_at=0,error='',attempts=0
         WHERE id=? AND actor=? AND state IN ('failed','cancelled')",
        params![now(), input.id, c.user],
    )?;
    c.access_log(&format!("task.retried/{}", input.id), "")?;
    load(c, &input.id)
}

#[cfg(test)]
mod tests {
    include!("platform_tasks_tests.rs");
}
