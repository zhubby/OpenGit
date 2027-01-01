// [INPUT]: 已验证的用户身份、仓库权限、Webhook scope、版本、实时出站策略、回调地址和只写签名密钥
// [OUTPUT]: 脱敏订阅、最近投递结果和随仓库事件一同提交的任务
// [POS]: 仅仓库管理员可配置，签名密钥使用实例卷上的独立 Webhook 密钥加密
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::instance_secrets::Keys;
use crate::{store::*, webhook_target};

const MAX_HOOKS: i64 = 20;

fn seal(root: &Path, repo: &str, hook: &str, url: &str, secret: Vec<u8>) -> R<String> {
    ensure!(
        (16..=1024).contains(&secret.len()),
        bad("webhook secret must be 16 to 1024 bytes")
    );
    Keys::Webhook.seal(root, format!("{repo}/{hook}/{url}"), secret)
}

pub(crate) fn open_secret(
    root: &Path,
    repo: &str,
    hook: &str,
    url: &str,
    sealed: &str,
) -> R<Vec<u8>> {
    Keys::Webhook.open(root, format!("{repo}/{hook}/{url}"), sealed)
}

fn admin(c: &Ctx, repo: &str, permission: &str) -> R<String> {
    // Full personal tokens retain the historical administrator contract. A
    // repository-scoped user token may manage hooks when it carries the
    // matching provider-neutral scope. Service tokens remain excluded from
    // this user-facing configuration surface.
    if c.permissions.is_empty() {
        c.unrestricted()?;
    } else {
        c.require(permission)?;
        ensure!(!c.service, denied());
    }
    let r = c.repo(repo, 1)?;
    ensure!(r.role == 5, denied());
    Ok(r.id)
}

fn actions(input: &mut WebhookInput) -> R<String> {
    ensure!(
        input.events.len() <= 32
            && input.events.iter().all(|v| {
                (1..=128).contains(&v.len())
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            }),
        bad("invalid webhook events")
    );
    input.events.sort_unstable();
    input.events.dedup();
    Ok(input.events.join(","))
}

fn history(db: &Connection, hook: &str) -> R<Vec<WebhookDelivery>> {
    list(
        db,
        "SELECT d.event,e.action,d.attempts,d.http_status,d.updated,d.retry_at,d.error
        FROM webhook_deliveries d JOIN events e ON e.id=d.event
        WHERE d.hook=? ORDER BY d.event DESC LIMIT 20",
        [&hook],
        |r| {
            let attempts: i64 = r.get(2)?;
            let next_attempt: i64 = r.get(5)?;
            let error: String = r.get(6)?;
            let status = if attempts == 0 {
                "pending"
            } else if next_attempt > 0 {
                "retrying"
            } else if error.is_empty() {
                "success"
            } else {
                "failed"
            };
            Ok(WebhookDelivery {
                event: r.get(0)?,
                action: r.get(1)?,
                status: status.into(),
                attempts,
                http_status: r.get(3)?,
                updated: r.get(4)?,
                next_attempt,
                error,
            })
        },
    )
}

pub(crate) fn list_webhooks(c: &Ctx, input: Repo) -> R<Webhooks> {
    let repo = admin(c, &input.repo, "webhooks:read")?;
    let mut webhooks = list(
        c.db,
        "SELECT id,url,actions,active,version,sealed='' FROM webhooks WHERE repo=? ORDER BY id",
        [&repo],
        |row| {
            let events: String = row.get(2)?;
            Ok(Webhook {
                repo: repo.clone(),
                id: row.get(0)?,
                url: row.get(1)?,
                events: events.split_terminator(',').map(String::from).collect(),
                active: row.get(3)?,
                version: row.get(4)?,
                needs_secret: row.get(5)?,
                deliveries: Vec::new(),
            })
        },
    )?;
    for hook in &mut webhooks {
        hook.deliveries = history(c.db, &hook.id)?;
    }
    Ok(Webhooks { webhooks })
}

pub(crate) fn create_webhook(c: &Ctx, mut input: WebhookInput) -> R<Webhook> {
    let repo = admin(c, &input.repo, "webhooks:write")?;
    ensure!(
        input.id.is_empty() && input.version == 0,
        bad("unexpected webhook identity")
    );
    let count: i64 =
        c.db.query_row("SELECT count(*) FROM webhooks WHERE repo=?", [&repo], |r| {
            r.get(0)
        })?;
    ensure!(count < MAX_HOOKS, full());
    let url = webhook_target::validate(c.db, &input.url)?;
    let actions = actions(&mut input)?;
    let id = id();
    let sealed = seal(c.root, &repo, &id, &url, input.secret.into_bytes())?;
    c.db.execute(
        "INSERT INTO webhooks(id,repo,url,sealed,actions,active,version) VALUES(?,?,?,?,?,?,1)",
        params![id, repo, url, sealed, actions, input.active],
    )?;
    c.access_log("webhook.created", &repo)?;
    Ok(Webhook {
        id,
        repo,
        url,
        events: input.events,
        active: input.active,
        version: 1,
        needs_secret: false,
        deliveries: Vec::new(),
    })
}

pub(crate) fn update_webhook(c: &Ctx, mut input: WebhookInput) -> R<Webhook> {
    let repo = admin(c, &input.repo, "webhooks:write")?;
    let (version, old_url, sealed): (i64, String, String) = c.db.query_row(
        "SELECT version,url,sealed FROM webhooks WHERE repo=? AND id=?",
        params![repo, input.id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    ensure!(version == input.version, stale());
    let url = if !input.active && old_url == input.url {
        old_url.clone()
    } else {
        webhook_target::validate(c.db, &input.url)?
    };
    let actions = actions(&mut input)?;
    let id = input.id;
    let sealed = if input.secret.is_empty() && !input.active && url == old_url {
        sealed
    } else {
        let secret = if input.secret.is_empty() {
            open_secret(c.root, &repo, &id, &old_url, &sealed)?
        } else {
            input.secret.into_bytes()
        };
        seal(c.root, &repo, &id, &url, secret)?
    };
    ensure!(
        c.db.execute(
            "UPDATE webhooks SET url=?,sealed=?,actions=?,active=?,version=version+1
        WHERE repo=? AND id=? AND version=?",
            params![url, sealed, actions, input.active, repo, id, version]
        )? == 1,
        stale()
    );
    // 不将旧事件转发到新的地址，也不在重新启用后补发停用前的积压。
    c.db.execute(
        "DELETE FROM webhook_deliveries WHERE hook=? AND retry_at>0",
        [&id],
    )?;
    c.access_log("webhook.updated", &repo)?;
    let deliveries = history(c.db, &id)?;
    Ok(Webhook {
        repo,
        id,
        url,
        events: input.events,
        active: input.active,
        version: version + 1,
        needs_secret: sealed.is_empty(),
        deliveries,
    })
}

pub(crate) fn delete_webhook(c: &Ctx, input: WebhookKey) -> R<Empty> {
    let repo = admin(c, &input.repo, "webhooks:write")?;
    ensure!(
        c.db.execute(
            "DELETE FROM webhooks WHERE repo=? AND id=? AND version=?",
            params![repo, input.id, input.version]
        )? == 1,
        stale()
    );
    c.access_log("webhook.deleted", &repo)?;
    Ok(Empty {})
}

pub(crate) fn enqueue(db: &Connection, repo: &str, action: &str, event: i64) -> R<usize> {
    // 事件名不允许逗号。两端补分隔符后仅匹配完整类型，空列表匹配全部。
    let matches = db.dialect(
        "instr(','||actions||',',?4)>0",
        "strpos(','||actions||',',?4)>0",
    );
    db.execute(
        &format!(
            "INSERT INTO webhook_deliveries(hook,event,updated,retry_at)
        SELECT id,?1,?2,?2 FROM webhooks WHERE repo=?3 AND active AND (actions='' OR {matches})"
        ),
        params![event, now(), repo, format!(",{action},")],
    )
}
