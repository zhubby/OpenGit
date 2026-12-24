// [INPUT]: 按账号与事件去重的邮件队列、即时 SMTP 配置、有效验证码、组织通知开关和仓库可见性
// [OUTPUT]: 事务外投递验证邮件和通知邮件，失败采用有界退避，过期租约可重新领取
// [POS]: 常驻循环由 Apalis 托管，队列不存凭据、明文验证码或私有仓库内容
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor, message::header::ContentType,
    transport::smtp::authentication::Credentials,
};

struct Task {
    login: String,
    event: i64,
    attempts: i64,
    lease: String,
}

fn next(c: &Ctx) -> R<Option<i64>> {
    c.db.query_row(
        "SELECT retry_at FROM mail_deliveries ORDER BY retry_at,event,login LIMIT 1",
        [],
        |r| r.get(0),
    )
    .optional()
}

fn claim(c: &Ctx) -> R<Option<Task>> {
    let time = now();
    let Some(task) =
        c.db.query_row(
            "SELECT login,event,attempts FROM mail_deliveries WHERE retry_at<=?
         ORDER BY retry_at,event,login LIMIT 1",
            [&time],
            |r| {
                Ok(Task {
                    login: r.get(0)?,
                    event: r.get(1)?,
                    attempts: r.get(2)?,
                    lease: id(),
                })
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    c.db.execute(
        "UPDATE mail_deliveries SET lease=?,retry_at=?,attempts=attempts+1 WHERE login=? AND event=?",
        params![task.lease, time+60, task.login, task.event],
    )?;
    Ok(Some(task))
}

struct Delivery {
    config: MailSettings,
    message: Message,
}

fn notice_allowed(c: &Ctx, task: &Task) -> R<bool> {
    let repo: Option<String> =
        c.db.query_row(
            "SELECT e.repo FROM inbox i JOIN events e ON e.id=i.event
         WHERE i.login=? AND i.event=? AND NOT EXISTS (
           SELECT 1 FROM prefs WHERE login=i.login AND repo=e.repo AND mute)",
            params![task.login, task.event],
            |r| r.get(0),
        )
        .optional()?;
    let Some(repo) = repo else { return Ok(false) };
    let organization_email_enabled: Option<bool> =
        c.db.query_row(
            "SELECT ons.email_enabled FROM org_notification_settings ons
             JOIN repos r ON r.owner=ons.org WHERE r.id=?",
            [&repo],
            |row| row.get(0),
        )
        .optional()?;
    if organization_email_enabled == Some(false) {
        return Ok(false);
    }
    let reader = Ctx {
        user: task.login.clone(),
        cap: 5,
        ..auth(c.db, c.root, "")?
    };
    Ok(reader.repo(&repo, 1).is_ok())
}

fn load(c: &Ctx, task: &Task) -> R<Option<Delivery>> {
    let (mut config, sealed) = settings(c.db)?;
    if !config.enabled || task.attempts >= 4 {
        return Ok(None);
    }
    let Some((email, verified, zh)) =
        c.db.query_row(
            "SELECT p.email,p.verified,coalesce(u.language,'auto')='zh-CN'
         FROM mail_deliveries d JOIN email_preferences p ON p.login=d.login
         JOIN principals a ON a.name=p.login LEFT JOIN user_preferences u ON u.login=p.login
         WHERE d.login=? AND d.event=? AND d.lease=? AND p.enabled AND NOT a.disabled",
            params![task.login, task.event, task.lease],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    let (subject, body) = if task.event == 0 {
        let Some(code) = challenge(c, &task.login, &email)? else {
            return Ok(None);
        };
        let code = String::from_utf8(code)?;
        if zh {
            (
                "OpenGit 邮箱验证码",
                format!("{code}\n\n请在 10 分钟内输入验证码。若非本人操作，请忽略此邮件。"),
            )
        } else {
            (
                "OpenGit verification code",
                format!(
                    "{code}\n\nEnter this code within 10 minutes. If you did not request it, ignore this email."
                ),
            )
        }
    } else {
        if !verified || !notice_allowed(c, task)? {
            return Ok(None);
        }
        if zh {
            (
                "OpenGit 通知",
                "你有一条新通知。登录 OpenGit，在通知中心查看详情。".to_owned(),
            )
        } else {
            ("OpenGit notification", "You have a new notification. Sign in to OpenGit and open Notifications to view it.".to_owned())
        }
    };
    check_server(&config)?;
    if !config.username.is_empty() {
        config.password =
            String::from_utf8(Keys::Mail.open(c.root, password_binding(&config), &sealed)?)?;
    }
    let message = Message::builder()
        .from(address(&config.sender)?.into())
        .to(address(&email)?.into())
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(body)?;
    Ok(Some(Delivery { config, message }))
}

async fn send(delivery: Delivery) -> R<()> {
    let config = delivery.config;
    type Client = AsyncSmtpTransport<Tokio1Executor>;
    let mut builder = match config.security.as_str() {
        "tls" => Client::relay(&config.host)?,
        "starttls" => Client::starttls_relay(&config.host)?,
        "local" => Client::builder_dangerous(config.host),
        _ => return Err(bad("invalid SMTP security")),
    };
    if !config.username.is_empty() {
        builder = builder.credentials(Credentials::new(config.username, config.password));
    }
    let client = builder
        .port(config.port as u16)
        .timeout(Some(Duration::from_secs(10)))
        .build();
    client
        .send(delivery.message)
        .await
        .map_err(|_| blocked("SMTP delivery failed"))?;
    Ok(())
}

fn finish(c: &Ctx, task: &Task, retry: bool) -> R<()> {
    if retry && let Some(delay) = [2, 10, 30].get(task.attempts as usize) {
        c.db.execute(
            "UPDATE mail_deliveries SET lease='',retry_at=? WHERE login=? AND event=? AND lease=?",
            params![now() + delay, task.login, task.event, task.lease],
        )?;
    } else {
        c.db.execute(
            "DELETE FROM mail_deliveries WHERE login=? AND event=? AND lease=?",
            params![task.login, task.event, task.lease],
        )?;
    }
    Ok(())
}

impl App {
    async fn deliver_mail(&self, task: Task) -> Result<(), Status> {
        let task = Arc::new(task);
        let loading = task.clone();
        let retry = match self
            .execute(String::new(), true, move |c| load(c, &loading))
            .await
        {
            Ok(Some(delivery)) => !matches!(
                tokio::time::timeout(Duration::from_secs(20), send(delivery)).await,
                Ok(Ok(()))
            ),
            Ok(None) => false,
            Err(_) => true,
        };
        if retry {
            eprintln!("mail delivery failed on attempt {}", task.attempts + 1);
        }
        self.run(String::new(), move |c| finish(c, &task, retry))
            .await
    }

    pub(crate) async fn process_mail(self) {
        loop {
            let wait = match self.execute(String::new(), true, next).await {
                Ok(Some(when)) if when <= now() => {
                    if let Ok(Some(task)) = self.run(String::new(), claim).await {
                        let _ = self.deliver_mail(task).await;
                        continue;
                    }
                    1
                }
                Ok(Some(when)) => (when - now()).clamp(0, 30) as u64,
                Ok(None) => 30,
                Err(_) => 2,
            };
            tokio::select! {
                _ = self.mail_wake.notified() => (),
                _ = tokio::time::sleep(Duration::from_secs(wait)) => (),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recheck_recipient_access_and_fence_old_attempts() -> R<()> {
        let root = tempfile::tempdir()?;
        let mut db = Connection::local(root.path())?;
        crate::migrations::prepare(root.path(), &mut db, Some(id()))?;
        db.execute_batch(
            "INSERT INTO principals(name,kind) VALUES('owner','user'), ('reader','user');
             INSERT INTO mail_settings VALUES(1,true,'127.0.0.1',25,'local','','system@example.invalid','');
             INSERT INTO email_preferences(login,email,enabled,verified) VALUES('reader','reader@example.invalid',true,true);",
        )?;
        let c = auth(&db, root.path(), "")?;
        let repo = Repository {
            id: "r".into(),
            owner: "owner".into(),
            name: "private".into(),
            ..Default::default()
        };
        db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES('r','owner','private',?)",
            [&encode(&repo)?],
        )?;
        db.execute("INSERT INTO grants VALUES('r','reader','',1)", [])?;
        let event = c.event("r", "issue", "private", 1)?;
        c.notify("r", event, "reader")?;
        let task = claim(&c)?.unwrap();
        assert!(load(&c, &task)?.is_some());
        db.execute(
            "INSERT INTO prefs VALUES('r','reader',false,false,true)",
            [],
        )?;
        assert!(load(&c, &task)?.is_none());
        db.execute("UPDATE prefs SET mute=false", [])?;
        db.execute(
            "UPDATE principals SET disabled=true WHERE name='reader'",
            [],
        )?;
        assert!(load(&c, &task)?.is_none());
        db.execute("UPDATE principals SET disabled=false", [])?;
        db.execute("DELETE FROM grants", [])?;
        assert!(load(&c, &task)?.is_none());

        // 模拟领取后进程中断，旧投递结果不能删除重新领取的任务。
        db.execute("UPDATE mail_deliveries SET retry_at=0", [])?;
        let current = claim(&c)?.unwrap();
        assert_ne!(task.lease, current.lease);
        finish(&c, &task, false)?;
        assert!(next(&c)?.is_some());
        finish(&c, &current, true)?;
        assert!(next(&c)?.unwrap() > now());
        for attempt in [2, 3] {
            db.execute("UPDATE mail_deliveries SET retry_at=0", [])?;
            let current = claim(&c)?.unwrap();
            assert_eq!(current.attempts, attempt);
            finish(&c, &current, true)?;
        }
        assert!(next(&c)?.is_none());
        Ok(())
    }
}
