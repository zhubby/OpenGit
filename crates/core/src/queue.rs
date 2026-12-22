// [INPUT]: 仓库读写权限、合并队列、原排队凭据和当前准入规则
// [OUTPUT]: 仓库内分页查询、失败退避、手动重试与跨仓公平轮询
// [POS]: 实例后台任务托管轮询，退避状态写入数据库，每次实际合并均重新鉴权和检查
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    issues,
    merge::{dequeue, evaluate, heads, perform},
    store::*,
};
type Position = (i64, String, i64);
fn failure_reason(error: &Status) -> &'static str {
    match error.code() {
        tonic::Code::FailedPrecondition if error.message() == "linear merge impossible" => {
            "linear_merge_impossible"
        }
        tonic::Code::FailedPrecondition => "precondition",
        tonic::Code::ResourceExhausted => "capacity",
        tonic::Code::Unavailable => "unavailable",
        _ => "merge_failed",
    }
}

fn failure_delay(count: i64) -> i64 {
    let shift = count.saturating_sub(1).clamp(0, 6) as u32;
    (8_i64.saturating_mul(1_i64 << shift)).min(300)
}

fn clear_backoff(c: &Ctx, (created, repo, number): &Position) -> R<usize> {
    c.db.execute(
        "DELETE FROM merge_queue_backoff WHERE repo=? AND number=? AND created=?",
        params![repo, number, created],
    )
}

fn failed(c: &Ctx, (created, repo, number): Position, error: &Status) -> R<()> {
    let previous =
        c.db.query_row(
            "SELECT failures FROM merge_queue_backoff WHERE repo=? AND number=? AND created=?",
            params![repo, number, created],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .unwrap_or(0);
    let failures = previous.saturating_add(1);
    let retry_at = now().saturating_add(failure_delay(failures));
    c.db.execute(
        "INSERT INTO merge_queue_backoff(repo,number,created,failures,reason,retry_at)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(repo,number) DO UPDATE SET
           created=excluded.created, failures=excluded.failures,
           reason=excluded.reason, retry_at=excluded.retry_at",
        params![
            repo,
            number,
            created,
            failures,
            failure_reason(error),
            retry_at
        ],
    )?;
    Ok(())
}

fn cursor(s: &str) -> R<(i64, i64)> {
    if s.is_empty() {
        return Ok((0, 0));
    }
    let (created, number) = s
        .split_once(':')
        .and_then(|(a, b)| Some((a.parse::<i64>().ok()?, b.parse::<i64>().ok()?)))
        .filter(|(a, b)| *a > 0 && *b > 0)
        .ok_or_else(|| bad("queue cursor"))?;
    Ok((created, number))
}

pub(crate) fn list_merge_queue(c: &Ctx, x: MergeQueueQuery) -> R<MergeQueue> {
    let r = c.repo(&x.repo, 1)?;
    let (created, number) = cursor(&x.after)?;
    ensure!((0..=200).contains(&x.limit), bad("queue limit"));
    let size = limit(x.limit);
    let mut entries = list(
        c.db,
        "SELECT q.created,q.number,q.method,q.head,
                coalesce(b.failures,0),coalesce(b.reason,''),coalesce(b.retry_at,0)
         FROM merge_queue q LEFT JOIN merge_queue_backoff b
           ON b.repo=q.repo AND b.number=q.number AND b.created=q.created
         WHERE q.repo=? AND (q.created,q.number)>(?,?)
         ORDER BY q.created,q.number LIMIT ?",
        params![r.id, created, number, size + 1],
        |row| {
            let failures = row.get::<_, i64>(4)?;
            let retry_at = row.get::<_, i64>(6)?;
            Ok(MergeQueueEntry {
                created: row.get(0)?,
                number: row.get(1)?,
                method: row.get(2)?,
                head: row.get(3)?,
                state: if failures == 0 {
                    "queued"
                } else if retry_at > now() {
                    "backoff"
                } else {
                    "retry_due"
                }
                .into(),
                failures,
                reason: row.get(5)?,
                retry_at,
            })
        },
    )?;
    let mut next = String::new();
    if entries.len() > size as usize {
        entries.pop();
        let last = entries.last().unwrap();
        next = format!("{}:{}", last.created, last.number);
    }
    Ok(MergeQueue { entries, next })
}

pub(crate) fn retry_merge(c: &Ctx, x: ItemKey) -> R<Empty> {
    let r = c.repo(&x.repo, 4)?;
    let (created, retry_at): (i64, i64) = c.db.query_row(
        "SELECT q.created,coalesce(b.retry_at,0) FROM merge_queue q
         LEFT JOIN merge_queue_backoff b ON b.repo=q.repo AND b.number=q.number AND b.created=q.created
         WHERE q.repo=? AND q.number=?",
        params![r.id, x.number],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    ensure!(retry_at > now(), blocked("merge is not in backoff"));
    c.event(&r.id, "merge.retry_requested", "", x.number)?;
    // 只提前调度，保留失败次数和队列原凭据。实际执行仍使用 run_queued。
    c.db.execute(
        "UPDATE merge_queue_backoff SET retry_at=? WHERE repo=? AND number=? AND created=?",
        params![now(), r.id, x.number, created],
    )?;
    Ok(Empty {})
}

// 退避随写事务串行更新，避免旧尝试的结果覆盖同秒重排或手动重试。
// 等待审批、检查、冲突消解属于正常轮询，清除先前的执行失败。
fn attempt(c: &Ctx, key: Position) -> R<bool> {
    match run_queued(c, key.clone()) {
        Ok(merged) => {
            clear_backoff(c, &key)?;
            Ok(merged)
        }
        Err(error) => {
            let error = status(error);
            let reason = failure_reason(&error);
            failed(c, key, &error)?;
            eprintln!("merge queue failure: {reason}");
            Ok(false)
        }
    }
}

// 轮次上界避免持续追加时永久跳过已经就绪的旧请求。游标只用于调度，
// 进程重启后从头扫描。每次执行都在独立事务中重新读取当前排队记录。
fn queue_page(c: &Ctx, after: &Position, end: Option<Position>) -> R<(Position, Vec<Position>)> {
    let position = |r: &Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
    let end = match end {
        Some(v) => v,
        None => c.db.query_row(
            "SELECT created,repo,number FROM merge_queue ORDER BY created DESC,repo DESC,number DESC LIMIT 1",
            [],position
        ).optional()?.unwrap_or_default()
    };
    let page = list(
        c.db,
        "SELECT created,repo,number FROM merge_queue
         WHERE (created,repo,number)>(?,?,?) AND (created,repo,number)<=(?,?,?)
           AND NOT EXISTS(
             SELECT 1 FROM merge_queue_backoff b
             WHERE b.repo=merge_queue.repo AND b.number=merge_queue.number
               AND b.created=merge_queue.created AND b.retry_at>?
           )
         ORDER BY created,repo,number LIMIT 64",
        params![after.0, after.1, after.2, end.0, end.1, end.2, now()],
        position,
    )?;
    Ok((end, page))
}

fn run_queued(c: &Ctx, (created, repo, number): Position) -> R<bool> {
    let entry = c.db.query_row(
        "SELECT q.method,q.head,coalesce(t.digest,'') FROM merge_queue q LEFT JOIN tokens t ON q.token=t.id
         WHERE q.repo=? AND q.number=? AND q.created=?",
        params![repo,number,created],
        |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?))
    ).optional()?;
    let Some((method, head, digest)) = entry else {
        return Ok(false);
    };
    let check = || {
        ensure!(!digest.is_empty(), unauth());
        let actor = Ctx {
            app: c.app,
            ..auth(c.db, c.root, &digest)?
        };
        actor.authorize("merge_with")?;
        let r = actor.repo(&repo, 4)?;
        let i = issues::load(&actor, &repo, number)?;
        let (live, base) = heads(&actor, &r, &i)?;
        ensure!(i.state == "open" && live == head, stale());
        Ok::<_, anyhow::Error>((actor, r, i, base))
    };
    let (actor, r, i, base) = match check() {
        Ok(result) => result,
        Err(e) => {
            let error = status(e);
            if !matches!(
                error.code(),
                tonic::Code::Unauthenticated
                    | tonic::Code::PermissionDenied
                    | tonic::Code::NotFound
                    | tonic::Code::Aborted
                    | tonic::Code::FailedPrecondition
            ) {
                return Err(error.into());
            }
            dequeue(c, &repo, number)?;
            c.event(&repo, "merge.cancelled", "stale or unauthorized", number)?;
            return Ok(false);
        }
    };
    if !evaluate(&actor, &r, &i)?.reasons.is_empty() {
        return Ok(false);
    }
    crate::security::space(actor.root, 0)?;
    perform(
        &actor,
        MergeSpec {
            repo,
            number,
            head,
            base,
            squash: false,
        },
        &method,
    )?;
    *c.journal.borrow_mut() = actor.journal.into_inner();
    Ok(true)
}

impl App {
    pub(crate) async fn process_queue(self) {
        let mut after = Position::default();
        let mut end = None;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let cursor = after.clone();
            let bound = end.clone();
            let (last, page) = match self
                .execute(String::new(), true, move |c| queue_page(c, &cursor, bound))
                .await
            {
                Ok(page) => page,
                Err(e) => {
                    eprintln!("merge queue: {e}");
                    continue;
                }
            };
            if page.is_empty() {
                after = Position::default();
                end = None;
                continue;
            }
            end = Some(last.clone());
            for key in page {
                after = key.clone();
                match self.run(String::new(), move |c| attempt(c, key)).await {
                    Ok(true) => break,
                    Ok(false) => (),
                    Err(e) => eprintln!("merge queue {}/{}: {e}", after.1, after.2),
                }
            }
            if after == last {
                after = Position::default();
                end = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_delays_and_redacted_errors() {
        let error = Status::internal("sensitive detail");
        for delay in [8, 16, 32, 64, 128, 256, 300, 300] {
            let count = match delay {
                8 => 1,
                16 => 2,
                32 => 3,
                64 => 4,
                128 => 5,
                256 => 6,
                _ => 7,
            };
            assert_eq!(failure_delay(count), delay);
        }
        assert_eq!(failure_reason(&error), "merge_failed");
        assert_eq!(
            failure_reason(&Status::failed_precondition("linear merge impossible")),
            "linear_merge_impossible"
        );
    }
}
