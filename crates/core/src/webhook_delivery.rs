// [INPUT]: 与仓库事件同事务提交的任务、实时出站策略、当前订阅版本和实例签名密钥
// [OUTPUT]: 签名 JSON POST、可跨重启续投的退避时间与脱敏投递结果
// [POS]: 实例后台任务托管投递，每个订阅最多一个并行请求，提交后唤醒，到期复查，网络与等待均不持有数据库事务
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{activity, store::*, webhook_target, webhooks};
use ring::hmac;
use std::collections::HashMap;
use tokio::task::JoinSet;

struct Task {
    hook: String,
    version: i64,
    url: String,
    allowed: String,
    event: i64,
    attempts: i64,
    retry_at: i64,
}

// 活跃请求由持有实例锁的唯一服务进程管理。进程崩溃时未确认任务仍为到期状态。
fn next(c: &Ctx, busy: Vec<String>) -> R<Option<Task>> {
    let mut exclude = ["", "", "", ""];
    for (slot, id) in exclude.iter_mut().zip(&busy) {
        *slot = id.as_str();
    }
    c.db.query_row(
        "SELECT h.id,h.version,h.url,d.event,d.attempts,d.retry_at FROM webhook_deliveries d
         JOIN webhooks h ON h.id=d.hook WHERE d.retry_at>0 AND h.active
         AND d.hook NOT IN (?,?,?,?) ORDER BY d.retry_at,d.event,d.hook LIMIT 1",
        params![exclude[0], exclude[1], exclude[2], exclude[3]],
        |r| {
            Ok(Task {
                hook: r.get(0)?,
                version: r.get(1)?,
                url: r.get(2)?,
                allowed: crate::deployment::webhook_origins(c.db)?,
                event: r.get(3)?,
                attempts: r.get(4)?,
                retry_at: r.get(5)?,
            })
        },
    )
    .optional()
}

struct Payload {
    event: Event,
    signing: hmac::Key,
}

// 在 DNS 和 TLS 客户端准备好后复核任务。停用、改址、删除或转移时旧任务已取消。
fn load(c: &Ctx, task: &Task) -> R<Option<Payload>> {
    // DNS 解析期间若收紧了策略，旧客户端不得继续使用原来的例外权限。
    ensure!(
        task.allowed == crate::deployment::webhook_origins(c.db)?,
        denied()
    );
    let row = c.db.query_row(
        "SELECT e.id,e.repo,e.actor,e.action,e.detail,e.number,e.created,h.sealed
         FROM webhook_deliveries d JOIN webhooks h ON h.id=d.hook
         JOIN events e ON e.id=d.event AND e.repo=h.repo
         WHERE d.hook=? AND d.event=? AND h.version=? AND h.active AND d.retry_at>0 AND d.attempts=?",
        params![task.hook,task.event,task.version,task.attempts],
        |r| Ok((activity::row(r)?,r.get::<_,String>(7)?))
    ).optional()?;
    let Some((mut event, sealed)) = row else {
        return Ok(None);
    };
    event.epoch = setting(c.db, "epoch")?;
    let key = webhooks::open_secret(c.root, &event.repo, &task.hook, &task.url, &sealed)?;
    Ok(Some(Payload {
        event,
        signing: hmac::Key::new(hmac::HMAC_SHA256, &key),
    }))
}

type Outcome = Result<u16, &'static str>;

async fn post(app: &App, task: Arc<Task>) -> Outcome {
    let (client, url) = webhook_target::client(&task.url, &task.allowed).await?;
    let payload = app
        .execute(String::new(), true, move |c| load(c, &task))
        .await
        .map_err(|e| {
            if e.code() == tonic::Code::PermissionDenied {
                "target_blocked"
            } else if e.code() == tonic::Code::FailedPrecondition {
                "key_unavailable"
            } else {
                "load_failed"
            }
        })?
        .ok_or("cancelled")?;
    let event = payload.event;
    let body = serde_json::to_vec(&event).map_err(|_| "invalid_event")?;
    let signature = hex::encode(hmac::sign(&payload.signing, &body).as_ref());
    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("X-OpenGit-Event", event.action)
        .header(
            "X-OpenGit-Delivery",
            format!("{}-{}", event.epoch, event.id),
        )
        .header("X-Hub-Signature-256", format!("sha256={signature}"))
        .body(body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "timeout"
            } else {
                "connection_failed"
            }
        })?;
    Ok(response.status().as_u16())
}

fn record(c: &Ctx, task: &Task, result: Outcome) -> R<()> {
    let updated = now();
    let error = match result {
        Ok(200..=299) => "",
        Ok(_) => "http_error",
        Err(reason) => reason,
    };
    let delay = match task.attempts {
        0 => 2,
        1 => 10,
        2 => 30,
        _ => 0,
    };
    let retry = if !error.is_empty() && delay > 0 {
        updated + delay
    } else {
        0
    };
    let changed = c.db.execute(
        "UPDATE webhook_deliveries SET attempts=attempts+1,http_status=?,updated=?,retry_at=?,error=?
         WHERE hook=? AND event=? AND attempts=? AND retry_at>0
         AND EXISTS(SELECT 1 FROM webhooks WHERE id=hook AND active AND version=?)",
        params![i64::from(result.unwrap_or_default()),updated,retry,error,task.hook,task.event,task.attempts,task.version])?;
    if changed == 1 && retry == 0 {
        c.db.execute("DELETE FROM webhook_deliveries WHERE hook=?1 AND retry_at=0 AND event <
            (SELECT event FROM webhook_deliveries WHERE hook=?1 AND retry_at=0 ORDER BY event DESC LIMIT 1 OFFSET 19)",
            [&task.hook])?;
    }
    Ok(())
}

impl App {
    async fn deliver_webhook(self, task: Task) {
        let task = Arc::new(task);
        let result = tokio::time::timeout(Duration::from_secs(20), post(&self, task.clone()))
            .await
            .unwrap_or(Err("timeout"));
        if result == Err("cancelled") {
            return;
        }
        // 短暂的数据库压力只重试确认，不立即重复外发。
        loop {
            let current = task.clone();
            if self
                .run(String::new(), move |c| record(c, &current, result))
                .await
                .is_ok()
            {
                break;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }

    pub(crate) async fn process_webhooks(self) {
        let mut pending = JoinSet::new();
        let mut busy = HashMap::new();
        loop {
            // 空闲时仅定期兜底，避免每秒为无订阅的 PostgreSQL 实例新建多条连接。
            let mut wait = Duration::from_secs(30);
            if pending.len() < 4 {
                let skip = busy.values().cloned().collect();
                match self
                    .execute(String::new(), true, move |c| next(c, skip))
                    .await
                {
                    Ok(Some(task)) if task.retry_at <= now() => {
                        let hook = task.hook.clone();
                        let handle = pending.spawn(self.clone().deliver_webhook(task));
                        busy.insert(handle.id(), hook);
                        continue;
                    }
                    Ok(Some(task)) => {
                        wait = wait.min(Duration::from_secs((task.retry_at - now()).max(0) as u64));
                    }
                    Ok(None) => (),
                    Err(e) => {
                        eprintln!("webhook queue: {}", e.code());
                        wait = Duration::from_secs(1);
                    }
                }
            }
            tokio::select! {
                Some(done) = pending.join_next_with_id(), if !pending.is_empty() => {
                    let id = match done {
                        Ok((id,())) => id,
                        Err(error) => error.id(),
                    };
                    busy.remove(&id);
                }
                _ = self.webhook_wake.notified() => (),
                _ = tokio::time::sleep(wait) => (),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_retries_and_history_preserve_pending_deliveries() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute_batch(
            "INSERT INTO repos(id,body) VALUES('r','{}');
             INSERT INTO webhooks VALUES('h','r','https://ci.example.org/','','push',true,1);",
        )?;
        let c = auth(&db, root.path(), "")?;
        let first = c.event("r", "push", "", 0)?;
        let mut task = next(&c, vec![])?.unwrap();
        assert_eq!(task.event, first);
        assert!(next(&c, vec![task.hook.clone()])?.is_none());
        for delay in [2, 10, 30, 0] {
            record(&c, &task, Ok(503))?;
            // 同一结果的迟到确认不应重复累计尝试。
            record(&c, &task, Ok(503))?;
            let (attempts, updated, retry, error): (i64, i64, i64, String) = db.query_row(
                "SELECT attempts,updated,retry_at,error FROM webhook_deliveries WHERE event=?",
                [&first],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            assert_eq!(attempts, task.attempts + 1);
            assert_eq!(error, "http_error");
            if delay > 0 {
                assert_eq!(retry - updated, delay);
                task = next(&c, vec![])?.unwrap();
            } else {
                assert_eq!(retry, 0);
                assert!(next(&c, vec![])?.is_none());
            }
        }
        let pending = c.event("r", "push", "", 0)?;
        record(&c, &next(&c, vec![])?.unwrap(), Err("timeout"))?;
        db.execute(
            "UPDATE webhook_deliveries SET retry_at=? WHERE event=?",
            params![now() + 300, pending],
        )?;
        for _ in 0..22 {
            let event = c.event("r", "push", "", 0)?;
            let current = next(&c, vec![])?.unwrap();
            assert_eq!(current.event, event);
            record(&c, &current, Ok(204))?;
        }
        let (count, oldest): (i64, i64) = db.query_row(
            "SELECT count(*),min(event) FROM webhook_deliveries",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        assert_eq!((count, oldest), (21, pending));
        assert_eq!(next(&c, vec![])?.unwrap().event, pending);
        Ok(())
    }
}
