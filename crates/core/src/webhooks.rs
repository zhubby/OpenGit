// [INPUT]: 已验证的个人身份、仓库权限、版本、回调地址和只写签名密钥
// [OUTPUT]: 脱敏订阅、最近投递结果和随仓库事件一同提交的任务
// [POS]: 仅仓库管理员可配置，签名密钥使用实例卷上的独立密钥加密
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{store::*, webhook_target};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use std::io::Write;

const MAX_HOOKS: i64 = 20;

fn random<const N: usize>() -> R<[u8; N]> {
    let mut value = [0; N];
    SystemRandom::new()
        .fill(&mut value)
        .map_err(|_| blocked("random source unavailable"))?;
    Ok(value)
}

fn master(root: &Path, create: bool) -> R<aead::LessSafeKey> {
    let path = root.join("webhook.key");
    // 创建只发生在独占写事务内，持久化密钥后才能提交第一条密文。
    if create && !path.try_exists()? {
        let mut file = tempfile::NamedTempFile::new_in(root)?;
        file.write_all(&random::<32>()?)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&path)?;
        fs::File::open(root)?.sync_all()?;
    }
    let bytes = fs::read(path).map_err(|_| blocked("webhook key unavailable"))?;
    let key = aead::UnboundKey::new(&aead::AES_256_GCM, &bytes)
        .map_err(|_| blocked("invalid webhook key"))?;
    Ok(aead::LessSafeKey::new(key))
}

fn binding(repo: &str, hook: &str, url: &str) -> aead::Aad<String> {
    aead::Aad::from(format!("{repo}/{hook}/{url}"))
}

fn seal(root: &Path, repo: &str, hook: &str, url: &str, mut secret: Vec<u8>) -> R<String> {
    ensure!(
        (16..=1024).contains(&secret.len()),
        bad("webhook secret must be 16 to 1024 bytes")
    );
    let nonce = random::<12>()?;
    master(root, true)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            binding(repo, hook, url),
            &mut secret,
        )
        .map_err(|_| blocked("cannot seal webhook key"))?;
    Ok(format!("{}{}", hex::encode(nonce), hex::encode(secret)))
}

pub(crate) fn open_secret(
    root: &Path,
    repo: &str,
    hook: &str,
    url: &str,
    sealed: &str,
) -> R<Vec<u8>> {
    let invalid = || blocked("replace webhook secret");
    let mut bytes = hex::decode(sealed).map_err(|_| invalid())?;
    let (nonce, body) = bytes.split_at_mut_checked(12).ok_or_else(invalid)?;
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| invalid())?;
    let secret = master(root, false)?
        .open_in_place(nonce, binding(repo, hook, url), body)
        .map_err(|_| invalid())?;
    Ok(secret.to_vec())
}

fn admin(c: &Ctx, repo: &str) -> R<String> {
    c.unrestricted()?;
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
    let repo = admin(c, &input.repo)?;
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
    let repo = admin(c, &input.repo)?;
    ensure!(
        input.id.is_empty() && input.version == 0,
        bad("unexpected webhook identity")
    );
    let count: i64 =
        c.db.query_row("SELECT count(*) FROM webhooks WHERE repo=?", [&repo], |r| {
            r.get(0)
        })?;
    ensure!(count < MAX_HOOKS, full());
    let url = webhook_target::validate(&input.url)?;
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
    let repo = admin(c, &input.repo)?;
    let (version, old_url, sealed): (i64, String, String) = c.db.query_row(
        "SELECT version,url,sealed FROM webhooks WHERE repo=? AND id=?",
        params![repo, input.id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    ensure!(version == input.version, stale());
    let url = if !input.active && old_url == input.url {
        old_url.clone()
    } else {
        webhook_target::validate(&input.url)?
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
    let repo = admin(c, &input.repo)?;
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
