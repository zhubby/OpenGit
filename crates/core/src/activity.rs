// [INPUT]: 审计事件、存储代次和个人订阅
// [OUTPUT]: 按仓复核可见性的通知页、Webhook 共用事件投影、最新仓库事件快照、事件续读、管理员统计与事件订阅
// [POS]: 事件订阅与数据库查询按系统配置分别限制并发，开流计入请求限额，后续逐批复核身份和读取权限，恢复后拒绝过期游标
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{database::Mode, store::*, transport::*};
use std::collections::HashMap;
pub fn set_preference(c: &Ctx, mut x: Preference) -> R<Preference> {
    x.repo = c.repo(&x.repo, 1)?.id;
    c.db.execute(
        "INSERT INTO prefs VALUES(?,?,?,?,?) ON CONFLICT(repo,login) DO UPDATE SET star=excluded.star, watch=excluded.watch,mute=excluded.mute",
        params![x.repo, c.user, x.star, x.watch, x.mute],
    )?;
    Ok(x)
}
pub fn get_preference(c: &Ctx, x: Repo) -> R<Preference> {
    let repo = c.repo(&x.repo, 1)?.id;
    Ok(c.db
        .query_row(
            "SELECT star,watch,mute FROM prefs WHERE repo=? AND login=?",
            params![repo, c.user],
            |row| {
                Ok(Preference {
                    repo: repo.clone(),
                    star: row.get(0)?,
                    watch: row.get(1)?,
                    mute: row.get(2)?,
                })
            },
        )
        .optional()?
        .unwrap_or(Preference {
            repo,
            ..Default::default()
        }))
}
pub(crate) fn row(r: &Row) -> R<Event> {
    Ok(Event {
        id: r.get(0)?,
        repo: r.get(1)?,
        actor: r.get(2)?,
        action: r.get(3)?,
        detail: r.get(4)?,
        number: r.get(5)?,
        created: r.get(6)?,
        epoch: String::new(),
    })
}
fn event_page(c: &Ctx, mut events: Vec<Event>) -> R<Events> {
    let epoch = setting(c.db, "epoch")?;
    for e in &mut events {
        e.epoch = epoch.clone();
    }
    Ok(Events { events, epoch })
}
pub fn events(c: &Ctx, repo: &str, n: i64, after: i64, size: i64) -> R<Events> {
    // 将全局审计和按仓续读分开，后者可以直接定位 event_repo(repo,id)。
    let events = if repo.is_empty() {
        list(
            c.db,
            "SELECT * FROM events WHERE id>?1 AND (?2=0 OR number=?2) ORDER BY id LIMIT ?3",
            params![after, n, limit(size)],
            row,
        )?
    } else {
        list(
            c.db,
            "SELECT * FROM events WHERE repo=?1 AND id>?2 AND (?3=0 OR number=?3) ORDER BY id LIMIT ?4",
            params![repo, after, n, limit(size)],
            row,
        )?
    };
    event_page(c, events)
}
pub fn list_events(c: &Ctx, x: EventQuery) -> R<Events> {
    let r = c.repo(&x.repo, 1)?;
    if x.latest {
        ensure!(
            x.after == 0 && x.epoch.is_empty(),
            bad("latest requires an initial event query")
        );
        // 用 event_repo(repo,id) 逆序读取，恢复升序后末条仍是续读游标。
        let mut recent = list(
            c.db,
            "SELECT * FROM events WHERE repo=? ORDER BY id DESC LIMIT ?",
            params![r.id, limit(x.limit)],
            row,
        )?;
        recent.reverse();
        return event_page(c, recent);
    }
    let out = events(c, &r.id, 0, x.after, x.limit)?;
    ensure!(
        (x.epoch.is_empty() && x.after == 0) || x.epoch == out.epoch,
        Status::out_of_range("snapshot required")
    );
    Ok(out)
}
pub fn audit(c: &Ctx, x: EventQuery) -> R<Events> {
    crate::security::audit_admin(c)?;
    ensure!(!x.latest, bad("latest is only supported by ListEvents"));
    events(c, &x.repo, 0, x.after, x.limit)
}
pub fn stats(c: &Ctx, _: Empty) -> R<HealthInfo> {
    ensure!(c.admin, denied());
    let count = |t: &str| {
        c.db.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0))
    };
    use std::sync::atomic::Ordering::Relaxed;
    let app = c.app.ok_or_else(denied)?;
    Ok(HealthInfo {
        free_bytes: crate::security::available(c.root)?,
        transactions: app.limits.calls.load(Relaxed),
        transaction_micros: app.limits.micros.load(Relaxed),
        git_in_bytes: app.limits.incoming.load(Relaxed),
        git_out_bytes: app.limits.outgoing.load(Relaxed),
        active_streams: app.stream_limits.active_streams(),
        users: count("principals WHERE kind='user'")?,
        repositories: count("repos")?,
        events: count("events")?,
        bytes: crate::maintenance::size(c.root)?,
        epoch: setting(c.db, "epoch")?,
        sqlite: if c.db.postgres() {
            String::new()
        } else {
            rusqlite::version().into()
        },
        ..crate::identity::health(c, Empty {})?
    })
}
pub fn list_notifications(c: &Ctx, x: Inbox) -> R<Notifications> {
    let mut out = Notifications::default();
    let mut cursor = x.after;
    let count = limit(x.limit) as usize;
    let mut batch = count;
    loop {
        let page = list(
            c.db,
            "SELECT e.*,i.seen FROM inbox i JOIN events e ON i.event=e.id
             WHERE i.login=? AND i.event>? AND (NOT ? OR NOT i.seen) ORDER BY i.event LIMIT ?",
            params![c.user, cursor, x.unread, batch as i64],
            |r| Ok((row(r)?, r.get(7)?)),
        )?;
        let done = page.len() < batch;
        // 同一只读事务内复用本批仓库的授权和维护租约，下一次 RPC 重新检查。
        let mut visible = HashMap::new();
        for (e, read) in page {
            cursor = e.id;
            if *visible
                .entry(e.repo.clone())
                .or_insert_with(|| c.repo(&e.repo, 1).is_ok())
            {
                out.notifications.push(Notice {
                    event: Some(e),
                    read,
                });
            }
            if out.notifications.len() == count {
                return Ok(out);
            }
        }
        if done {
            break;
        }
        // 仅在可见性过滤后仍缺少记录时扩大扫描范围。
        batch = 200;
    }
    Ok(out)
}
pub fn mark_read(c: &Ctx, x: Inbox) -> R<Empty> {
    c.unrestricted()?;
    c.db.execute(
        "UPDATE inbox SET seen=true WHERE login=?1 AND (?2=0 OR event=?2)",
        params![c.user, x.id],
    )?;
    Ok(Empty {})
}
pub async fn subscribe(
    app: &App,
    req: Request<EventQuery>,
) -> Result<Response<Stream<Event>>, Status> {
    let digest = bearer(&req)?;
    if req.get_ref().latest {
        return Err(Status::invalid_argument(
            "latest is only supported by ListEvents",
        ));
    }
    // 在首次查询前取得独立的订阅名额，长期连接不会占用 Git 和文件传输名额。
    let permit = app.stream_limits.subscribe()?;
    let mut x = req.into_inner();
    let app = app.clone();
    let page = |q| {
        move |c: &Ctx| {
            c.authorize("list_events")?;
            list_events(c, q)
        }
    };
    let mut batch = app
        .execute_mode(
            TransactionOrigin::SubscriptionOpen(digest.clone()),
            Mode::Write,
            None,
            page(x.clone()),
        )
        .await?;
    let mut last_write = now();
    x.epoch = batch.epoch.clone();
    Ok(pipe(move |tx| async move {
        let _permit = permit;
        loop {
            for e in batch.events {
                x.after = e.id;
                tx.send(Ok(e)).await?;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            // 仅在令牌使用时间可再次更新时申请写事务，其他批次与 ListEvents 一样只读。
            let read_only = now() - last_write <= 60;
            batch = app
                .execute_mode(
                    TransactionOrigin::SubscriptionPoll(digest.clone()),
                    if read_only { Mode::Read } else { Mode::Write },
                    None,
                    page(x.clone()),
                )
                .await?;
            if !read_only {
                last_write = now();
            }
        }
    }))
}
