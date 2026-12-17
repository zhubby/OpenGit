// [INPUT]: 审计事件、存储代次和个人订阅
// [OUTPUT]: 通知、事件续读、管理员统计与仓库导出
// [POS]: 所有查询按当前可见性过滤，恢复后拒绝过期游标
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{store::*, transport::*};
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
fn row(r: &Row) -> R<Event> {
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
pub fn events(c: &Ctx, repo: &str, n: i64, after: i64, size: i64) -> R<Events> {
    let epoch = setting(c.db, "epoch")?;
    let mut events = list(
        c.db,
        "SELECT * FROM events WHERE (?1='' OR repo=?1) AND (?2=0 OR number=?2) AND id>?3 ORDER BY id LIMIT ?4",
        params![repo, n, after, limit(size)],
        row,
    )?;
    for e in &mut events {
        e.epoch = epoch.clone();
    }
    Ok(Events { events, epoch })
}
pub fn list_events(c: &Ctx, x: EventQuery) -> R<Events> {
    let r = c.repo(&x.repo, 1)?;
    let out = events(c, &r.id, 0, x.after, x.limit)?;
    ensure!(
        (x.epoch.is_empty() && x.after == 0) || x.epoch == out.epoch,
        Status::out_of_range("snapshot required")
    );
    Ok(out)
}
pub fn audit(c: &Ctx, x: EventQuery) -> R<Events> {
    ensure!(c.admin, denied());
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
        active_streams: 8 - app.streams.available_permits() as u64,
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
    loop {
        let page = list(
            c.db,
            "SELECT e.*,i.seen FROM inbox i JOIN events e ON event=id WHERE login=? AND id>? AND (NOT ? OR NOT seen) ORDER BY id LIMIT 200",
            params![c.user, cursor, x.unread],
            |r| Ok((row(r)?, r.get(7)?)),
        )?;
        if page.is_empty() {
            break;
        }
        for (e, read) in page {
            cursor = e.id;
            if c.repo(&e.repo, 1).is_ok() {
                out.notifications.push(Notice {
                    event: Some(e),
                    read,
                });
            }
            if out.notifications.len() >= limit(x.limit) as usize {
                return Ok(out);
            }
        }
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
    let mut x = req.into_inner();
    let app = app.clone();
    let mut batch = app
        .run(digest.clone(), {
            let q = x.clone();
            move |c| {
                c.require("events:read")?;
                list_events(c, q)
            }
        })
        .await?;
    x.epoch = batch.epoch.clone();
    Ok(pipe(move |tx| async move {
        loop {
            for e in batch.events {
                x.after = e.id;
                tx.send(Ok(e)).await?;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            let q = x.clone();
            batch = app.run(digest.clone(), move |c| list_events(c, q)).await?;
        }
    }))
}
pub async fn export(app: &App, req: Request<Repo>) -> Result<Response<Stream<Chunk>>, Status> {
    let digest = bearer(&req)?;
    let key = req.into_inner().repo;
    let app = app.clone();
    let repo = app
        .run(digest.clone(), move |c| {
            let r = c.repo(&key, 1)?;
            ensure!(r.role == 5 && c.permissions.is_empty(), denied());
            Ok(r.id)
        })
        .await?;
    Ok(pipe(move |tx| async move {
        for table in [
            "metadata", "items", "comments", "reviews", "checks", "releases", "assets",
        ] {
            let mut last = 0;
            loop {
                let key = repo.clone();
                let rows=app.run(digest.clone(),move|c|{
 ensure!(c.repo(&key,1)?.role==5,denied());
 list(c.db,&format!("SELECT rowid,body FROM {table} WHERE repo=? AND rowid>? ORDER BY rowid LIMIT 32"),params![key,last],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))
 }).await?;
                if rows.is_empty() {
                    break;
                }
                for (id, body) in rows {
                    last = id;
                    let line = format!("{{\"type\":\"{table}\",\"data\":{body}}}\n");
                    for buf in line.as_bytes().chunks(65536) {
                        tx.send(Ok(Chunk {
                            data: buf.to_vec(),
                            meta: None,
                        }))
                        .await?;
                    }
                }
            }
        }
        Ok(())
    }))
}
