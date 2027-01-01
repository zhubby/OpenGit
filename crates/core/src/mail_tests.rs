// [INPUT]: 临时 SQLite 实例、个人偏好、仅监听回环地址的 SMTP 接收端
// [OUTPUT]: 配置权限、凭据绑定、管理员测试邮件授权与限频、事务队列与真实 SMTP 投递回归
// [POS]: Rust 核心的邮件边界测试，不接触外部发件服务器或收件人
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    task::JoinSet,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

fn smtp(port: u16) -> MailSettings {
    MailSettings {
        enabled: true,
        host: "127.0.0.1".into(),
        port: port.into(),
        security: "local".into(),
        sender: "system@example.invalid".into(),
        ..Default::default()
    }
}

fn pref() -> EmailPreferences {
    EmailPreferences {
        enabled: true,
        email: "user@example.invalid".into(),
        ..Default::default()
    }
}

fn fixture(root: &Path) -> R<Connection> {
    let mut db = Connection::local(root)?;
    crate::migrations::prepare(root, &mut db, Some(id()))?;
    db.execute_batch(
        "INSERT INTO principals(name,kind,admin) VALUES('alice','user',true),('bob','user',false);",
    )?;
    Ok(db)
}

fn alice<'a>(db: &'a Connection, root: &'a Path) -> R<Ctx<'a>> {
    Ok(Ctx {
        user: "alice".into(),
        admin: true,
        cap: 5,
        ..auth(db, root, "")?
    })
}

#[test]
fn settings_are_admin_only_write_only_and_bound_to_server() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let mut c = alice(&db, root.path())?;
    c.admin = false;
    assert!(get_mail_settings(&c, Empty {}).is_err());
    assert!(update_mail_settings(&c, smtp(25)).is_err());
    c.admin = true;
    c.service = true;
    assert!(get_mail_settings(&c, Empty {}).is_err());
    assert!(get_email_preferences(&c, Empty {}).is_err());
    c.service = false;
    assert!(!get_mail_settings(&c, Empty {})?.enabled);
    assert!(update_email_preferences(&c, pref()).is_err());
    let mut server = smtp(25);
    server.host = "example.invalid".into();
    assert!(update_mail_settings(&c, server.clone()).is_err());
    server.host = "127.0.0.1".into();
    server.username = "sender".into();
    server.password = "test-secret".into();
    assert!(update_mail_settings(&c, server.clone()).is_err());
    server.host = "smtp.example.invalid".into();
    server.security = "starttls".into();
    server.port = 587;
    let mut saved = update_mail_settings(&c, server)?;
    assert!(saved.has_password && saved.password.is_empty());
    assert_eq!(saved, get_mail_settings(&c, Empty {})?);
    let (_, sealed) = settings(&db)?;
    assert!(!sealed.contains("test-secret"));
    assert_eq!(
        Keys::Mail.open(root.path(), password_binding(&saved), &sealed)?,
        b"test-secret"
    );
    assert_eq!(update_mail_settings(&c, saved.clone())?, saved);
    saved.host = "other.example.invalid".into();
    assert!(update_mail_settings(&c, saved.clone()).is_err());
    assert!(
        Keys::Mail
            .open(root.path(), password_binding(&saved), &sealed)
            .is_err()
    );
    saved.username.clear();
    assert!(!update_mail_settings(&c, saved)?.has_password);
    Ok(())
}

#[test]
fn only_a_current_code_works_and_disable_cannot_bypass_rate_limit() -> R<()> {
    let root = tempfile::tempdir()?;
    let db = fixture(root.path())?;
    let c = alice(&db, root.path())?;
    update_mail_settings(&c, smtp(2525))?;
    let mut input = pref();
    input.verified = true;
    assert!(!update_email_preferences(&c, input.clone())?.verified);
    let code = String::from_utf8(challenge(&c, &c.user, &input.email)?.unwrap())?;
    assert_eq!(code.len(), 6);
    let wrong = if code == "000000" { "111111" } else { "000000" };
    for _ in 0..MAX_FAILURES {
        assert!(!verify_email(&c, EmailVerification { code: wrong.into() })?.verified);
    }
    assert!(!verify_email(&c, EmailVerification { code })?.verified);
    update_email_preferences(&c, EmailPreferences::default())?;
    assert!(update_email_preferences(&c, input.clone()).is_err());
    db.execute("UPDATE email_preferences SET sent_at=0", [])?;
    update_email_preferences(&c, input.clone())?;
    let code = String::from_utf8(challenge(&c, &c.user, &input.email)?.unwrap())?;
    db.execute(
        "UPDATE email_preferences SET sent_at=?",
        [&(now() - LIFETIME)],
    )?;
    assert!(!verify_email(&c, EmailVerification { code })?.verified);
    let mut server = smtp(2525);
    server.enabled = false;
    update_mail_settings(&c, server)?;
    assert_eq!(
        db.query_row("SELECT count(*) FROM mail_deliveries", [], |r| r
            .get::<_, i64>(0))?,
        0
    );
    assert!(!update_email_preferences(&c, EmailPreferences::default())?.enabled);
    Ok(())
}

// 只接受一封测试邮件。未开放 AUTH，不打印或持久化验证码。
async fn receive(listener: &TcpListener) -> R<String> {
    let (stream, _) = listener.accept().await?;
    let (read, mut write) = stream.into_split();
    let mut reader = BufReader::new(read).lines();
    write.write_all(b"220 localhost ready\r\n").await?;
    let mut data = String::new();
    while let Some(line) = reader.next_line().await? {
        if line == "DATA" {
            write.write_all(b"354 send message\r\n").await?;
            while let Some(line) = reader.next_line().await? {
                if line == "." {
                    break;
                }
                data.push_str(&line);
                data.push('\n');
            }
        } else if line == "QUIT" {
            write.write_all(b"221 bye\r\n").await?;
            break;
        } else {
            assert!(
                line.starts_with("EHLO ")
                    || line.starts_with("MAIL FROM:")
                    || line.starts_with("RCPT TO:<")
            );
        }
        write.write_all(b"250 ok\r\n").await?;
    }
    Ok(data)
}

#[tokio::test]
async fn test_email_checks_live_admin_and_sends_once_without_a_queue() -> R<()> {
    use opengit_proto::api::open_git_server::OpenGit;
    use tonic::Code;

    let root = tempfile::tempdir()?;
    let app = App::open(root.path())?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let (admin, service) = app
        .run(String::new(), |c| {
            c.db.execute(
                "INSERT INTO principals(name,kind,admin) VALUES('alice','user',true)",
                [],
            )?;
            let issue = |service| {
                crate::identity::issue(
                    c.db,
                    "alice",
                    TokenSpec {
                        role: 5,
                        service,
                        ..Default::default()
                    },
                )
            };
            Ok((issue(false)?, issue(true)?))
        })
        .await?;
    let request = |credential: &Credential| {
        let mut req = Request::new(TestEmailRequest {
            recipient: "recipient@example.test".into(),
        });
        req.metadata_mut().insert(
            "authorization",
            format!("Bearer {}", credential.token).parse().unwrap(),
        );
        req.metadata_mut()
            .insert("x-request-id", "test-mail".parse().unwrap());
        req
    };
    let rejected = |req| async {
        let err = app.send_test_email(req).await.unwrap_err();
        assert_eq!(err.metadata().get("x-request-id").unwrap(), "test-mail");
        err.code()
    };
    assert_eq!(rejected(request(&service)).await, Code::PermissionDenied);
    assert_eq!(rejected(request(&admin)).await, Code::FailedPrecondition);
    let mut keyed = request(&admin);
    keyed
        .metadata_mut()
        .insert("idempotency-key", "no-replay".parse()?);
    assert_eq!(rejected(keyed).await, Code::InvalidArgument);
    app.run(hash(&admin.token), move |c| {
        update_mail_settings(c, smtp(port))
    })
    .await?;
    for recipient in [
        "bad",
        "a@example.test,b@example.test",
        "a@example.test\r\nBcc: b@example.test",
    ] {
        let mut req = request(&admin);
        req.get_mut().recipient = recipient.into();
        assert_eq!(rejected(req).await, Code::InvalidArgument);
    }

    // 没有启动后台任务。SMTP 收件前先完成一次独立的写事务。
    let relay = async {
        let (mut stream, _) = timeout(Duration::from_secs(5), listener.accept()).await??;
        app.run(String::new(), |c| {
            assert_eq!(c.db.query_row(
                "SELECT count(*) FROM audit_log WHERE action='mail.test_requested' AND actor='alice' AND repo=''",
                [], |r| r.get::<_, i64>(0),
            )?, 1);
            Ok(())
        }).await?;
        stream.write_all(b"554 private relay error\r\n").await?;
        Ok::<_, anyhow::Error>(())
    };
    let (reply, result) = tokio::join!(app.send_test_email(request(&admin)), relay);
    result?;
    let err = reply.unwrap_err();
    assert_eq!(err.code(), Code::FailedPrecondition);
    assert_eq!(err.message(), "SMTP delivery failed");
    for _ in 0..2 {
        let (reply, message) = tokio::join!(
            app.send_test_email(request(&admin)),
            timeout(Duration::from_secs(5), receive(&listener))
        );
        assert_eq!(reply?.metadata().get("x-request-id").unwrap(), "test-mail");
        let message = message??;
        assert!(message.contains("Subject: OpenGit test email"));
        assert!(message.contains("To: recipient@example.test"));
    }
    assert_eq!(rejected(request(&admin)).await, Code::ResourceExhausted);
    app.run(String::new(), |c| {
        assert_eq!(c.db.query_row(
            "SELECT (SELECT count(*) FROM mail_deliveries) + (SELECT count(*) FROM account_email_deliveries)
                + (SELECT count(*) FROM email_preferences)", [], |r| r.get::<_, i64>(0),
        )?, 0);
        c.db.execute("UPDATE principals SET admin=false WHERE name='alice'", [])?;
        Ok(())
    }).await?;
    assert_eq!(rejected(request(&admin)).await, Code::PermissionDenied);
    Ok(())
}

#[tokio::test]
async fn local_smtp_verifies_then_delivers_only_new_visible_notifications() -> R<()> {
    let root = tempfile::tempdir()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let app = App::open(root.path())?;
    app.run(String::new(), move |c| {
        c.db.execute(
            "INSERT INTO principals(name,kind,admin) VALUES('alice','user',true)",
            [],
        )?;
        let account = alice(c.db, c.root)?;
        let repo = Repository {
            id: "r".into(),
            owner: "alice".into(),
            name: "private".into(),
            ..Default::default()
        };
        c.db.execute(
            "INSERT INTO repos(id,owner,name,body) VALUES('r','alice','private',?)",
            [&encode(&repo)?],
        )?;
        c.db.execute("INSERT INTO prefs VALUES('r','alice',false,true,false)", [])?;
        update_mail_settings(&account, smtp(port))?;
        update_email_preferences(&account, pref())?;
        c.event("r", "push", "before verification", 0)?;
        Ok(())
    })
    .await?;
    let cancel = CancellationToken::new();
    let mut workers = JoinSet::new();
    app.start_background_tasks(&mut workers, cancel.clone());
    let verification = timeout(Duration::from_secs(10), receive(&listener)).await??;
    assert!(verification.contains("Subject: OpenGit verification code"));
    let code = verification
        .lines()
        .find(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_digit()))
        .unwrap()
        .to_owned();
    app.run(String::new(), move |c| {
        let account = alice(c.db, c.root)?;
        assert!(verify_email(&account, EmailVerification { code })?.verified);
        let count = || {
            c.db.query_row("SELECT count(*) FROM mail_deliveries", [], |r| {
                r.get::<_, i64>(0)
            })
        };
        assert_eq!(count()?, 0);
        c.db.execute("UPDATE prefs SET mute=true", [])?;
        let event = c.event("r", "issue", "muted", 1)?;
        c.notify("r", event, "alice")?;
        assert_eq!(count()?, 0);
        c.db.execute("UPDATE prefs SET mute=false", [])?;
        let event = c.event("r", "issue", "private details", 2)?;
        c.notify("r", event, "alice")?;
        assert_eq!(count()?, 1);
        Ok(())
    })
    .await?;
    let notice = timeout(Duration::from_secs(10), receive(&listener)).await??;
    assert!(notice.contains("Subject: OpenGit notification"));
    assert!(!notice.contains("private"));
    crate::shutdown_background_tasks(&mut workers, cancel).await;
    Ok(())
}

#[tokio::test]
async fn account_email_actions_are_delivered_and_consumed_once() -> R<()> {
    let root = tempfile::tempdir()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let app = App::open(root.path())?;
    app.run(String::new(), move |c| {
        update_mail_settings(
            &Ctx {
                user: "opengit".into(),
                admin: true,
                cap: 5,
                ..auth(c.db, c.root, "")?
            },
            smtp(port),
        )?;
        c.db.execute(
            "UPDATE registration_settings SET mode='verified_email' WHERE id=1",
            [],
        )?;
        crate::account_security::register_with_email_verification(
            c,
            PasswordCredentials {
                login: "alice".into(),
                password: "password-123".into(),
                email: "alice@example.org".into(),
            },
        )?;
        Ok(())
    })
    .await?;
    let cancel = CancellationToken::new();
    let mut workers = JoinSet::new();
    app.start_background_tasks(&mut workers, cancel.clone());
    let verification = timeout(Duration::from_secs(10), receive(&listener)).await??;
    assert!(
        verification.contains("Subject: OpenGit verification code")
            || verification.contains("Subject: OpenGit verify your email")
    );
    let token = verification
        .lines()
        .find(|line| line.starts_with("og_email_"))
        .unwrap()
        .to_owned();
    app.run(String::new(), move |c| {
        let result = crate::account_security::verify_account_email(c, EmailAction { token })?;
        assert!(result.credential.is_some());
        Ok(())
    })
    .await?;
    app.run(String::new(), |c| {
        crate::account_security::request_password_reset(
            c,
            PasswordResetRequest {
                email: "alice@example.org".into(),
            },
        )
    })
    .await?;
    let reset = timeout(Duration::from_secs(10), receive(&listener)).await??;
    assert!(reset.contains("Subject: OpenGit password reset"));
    let token = reset
        .lines()
        .find(|line| line.starts_with("og_reset_"))
        .unwrap()
        .to_owned();
    app.run(String::new(), move |c| {
        let result = crate::account_security::complete_password_reset(
            c,
            PasswordResetCompletion {
                token: token.clone(),
                password: "password-456".into(),
            },
        )?;
        assert_eq!(result.login, "alice");
        assert!(
            crate::account_security::complete_password_reset(
                c,
                PasswordResetCompletion {
                    token,
                    password: "password-789".into()
                }
            )
            .is_err()
        );
        Ok(())
    })
    .await?;
    crate::shutdown_background_tasks(&mut workers, cancel).await;
    Ok(())
}
