// [INPUT]: 独立 OpenGit 进程、仓库管理员与受限凭证、真实 Git 和精确放行的回环 HTTP 接收器
// [OUTPUT]: 服务端 Webhook 授权、实时策略与重试、配置校验、启停删除、仓库转移与软删除撤销、事件过滤、签名、重启重试和跨引擎整库恢复后清除原机部署设置
// [POS]: 通过 gRPC 管理并对照 ListEvents 的原始事件核验 HTTP 投递，无外部依赖
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use ring::hmac;
use std::{
    io::{ErrorKind, Read, Write},
    net::TcpListener,
    slice::from_ref,
    time::{Duration, Instant},
};

const SIGNING_KEY: &str = "test-only-webhook-signing-key";
const FAILURE_BODY: &str = "private-response-marker";

async fn launch_hooks(data: &Path, origin: &str) -> (Server, Client) {
    let mut cmd = Command::new(SERVER);
    if data.ends_with("restore") {
        restored_database(&mut cmd);
    }
    cmd.env("OPENGIT_WEBHOOK_ALLOWED_ORIGINS", origin);
    let (server, client, _) = spawn_server(data, cmd).await;
    (server, client)
}

fn input(repo: &str, origin: &str) -> WebhookInput {
    WebhookInput {
        repo: repo.into(),
        url: format!("{origin}/events"),
        secret: SIGNING_KEY.into(),
        active: true,
        events: vec!["push".into()],
        ..Default::default()
    }
}

fn edit(hook: &Webhook) -> WebhookInput {
    WebhookInput {
        repo: hook.repo.clone(),
        id: hook.id.clone(),
        url: hook.url.clone(),
        events: hook.events.clone(),
        active: hook.active,
        version: hook.version,
        secret: String::new(),
    }
}

fn key(hook: &Webhook) -> WebhookKey {
    WebhookKey {
        repo: hook.repo.clone(),
        id: hook.id.clone(),
        version: hook.version,
    }
}

async fn list(c: &mut Client, token: &str, repo: &str) -> Vec<Webhook> {
    let response = call!(c, token, list_webhooks, Repo { repo: repo.into() });
    let json = serde_json::to_string(&response).unwrap();
    for private in [SIGNING_KEY, FAILURE_BODY, token] {
        assert!(!json.contains(private));
    }
    response.webhooks
}

#[tokio::test]
async fn webhook_management_requires_personal_admin_and_current_version() {
    let tmp = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (_server, mut c) = launch_hooks(tmp.path(), &origin).await;
    let owner = activate(&mut c).await;
    let bob = invite(&mut c, &owner).await;
    let repo = call!(
        c,
        &owner,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    )
    .id;
    let grant = |role| Grant {
        repo: repo.clone(),
        login: "bob".into(),
        role,
        ..Default::default()
    };
    call!(c, &owner, set_collaborator, grant(4));
    let restricted = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 5,
            ..Default::default()
        }
    )
    .token;
    let spec = input(&repo, &origin);
    let mut invalid = Vec::new();
    // 只放行指定端口，不允许在 URL 中传递凭据或查询参数。
    let other = TcpListener::bind("127.0.0.1:0").unwrap();
    for url in [
        format!("http://{}/events", other.local_addr().unwrap()),
        format!("http://user:pass@{}/events", listener.local_addr().unwrap()),
        format!("{origin}/events?token=private"),
        format!("{origin}/events#fragment"),
    ] {
        invalid.push(WebhookInput {
            url,
            ..spec.clone()
        });
    }
    for secret in [String::new(), "a".repeat(15), "界".repeat(342)] {
        invalid.push(WebhookInput {
            secret,
            ..spec.clone()
        });
    }
    for events in [
        vec!["issue.*".into()],
        vec!["x".repeat(129)],
        (0..33).map(|i| format!("action{i}")).collect(),
    ] {
        invalid.push(WebhookInput {
            events,
            ..spec.clone()
        });
    }
    for bad in invalid {
        let err = c.create_webhook(req(&owner, bad)).await.unwrap_err();
        assert_eq!(err.code(), Code::InvalidArgument);
        assert!(!err.message().contains(SIGNING_KEY));
    }
    assert!(list(&mut c, &owner, &repo).await.is_empty());
    let hook = call!(c, &owner, create_webhook, spec.clone());
    assert_eq!(hook.repo, repo);
    assert!(hook.active && !hook.id.is_empty());
    assert!(!serde_json::to_string(&hook).unwrap().contains(SIGNING_KEY));
    for denied in [&bob, &restricted] {
        let query = Repo { repo: repo.clone() };
        for err in [
            c.list_webhooks(req(denied, query)).await.unwrap_err(),
            c.create_webhook(req(denied, spec.clone()))
                .await
                .unwrap_err(),
            c.update_webhook(req(denied, edit(&hook)))
                .await
                .unwrap_err(),
            c.delete_webhook(req(denied, key(&hook))).await.unwrap_err(),
        ] {
            assert_eq!(err.code(), Code::PermissionDenied);
        }
    }
    let scoped_read = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 5,
            scopes: vec!["webhooks:read".into()],
            ..Default::default()
        }
    )
    .token;
    let low_role_read = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 1,
            scopes: vec!["webhooks:read".into()],
            ..Default::default()
        }
    )
    .token;
    assert!(
        !call!(c, &low_role_read, get_token_identity, Empty {})
            .capabilities
            .iter()
            .any(|value| value == "webhooks.read")
    );
    let scoped_write = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            repo: repo.clone(),
            role: 5,
            scopes: vec!["webhooks:write".into()],
            ..Default::default()
        }
    )
    .token;
    assert_eq!(list(&mut c, &scoped_read, &repo).await, from_ref(&hook));
    assert_eq!(
        c.create_webhook(req(&scoped_read, spec.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::PermissionDenied
    );
    let scoped_hook = call!(c, &scoped_write, create_webhook, spec.clone());
    let mut scoped_change = edit(&scoped_hook);
    scoped_change.active = false;
    let scoped_hook = call!(c, &scoped_write, update_webhook, scoped_change);
    call!(c, &scoped_write, delete_webhook, key(&scoped_hook));
    call!(c, &owner, set_collaborator, grant(5));
    assert_eq!(list(&mut c, &bob, &repo).await, from_ref(&hook));
    let mut change = edit(&hook);
    change.active = false;
    change.events.clear();
    let paused = call!(c, &bob, update_webhook, change);
    assert!(paused.version > hook.version && !paused.active && paused.events.is_empty());
    assert_eq!(
        c.update_webhook(req(&owner, edit(&hook)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(
        c.delete_webhook(req(&owner, key(&hook)))
            .await
            .unwrap_err()
            .code(),
        Code::Aborted
    );
    assert_eq!(list(&mut c, &owner, &repo).await, from_ref(&paused));
    call!(c, &owner, delete_webhook, key(&paused));
    assert!(list(&mut c, &owner, &repo).await.is_empty());

    // 接收方不继承旧管理员设置的外发地址，撤销删除时也不重新激活。
    call!(c, &owner, create_webhook, spec.clone());
    let mut transfer = Transfer {
        repo: repo.clone(),
        owner: "bob".into(),
        accept: false,
    };
    call!(c, &owner, transfer_repository, transfer.clone());
    transfer.accept = true;
    call!(c, &bob, transfer_repository, transfer);
    assert!(list(&mut c, &bob, &repo).await.is_empty());
    call!(c, &bob, create_webhook, spec);
    let key = Repo { repo: repo.clone() };
    call!(c, &bob, delete_repository, key.clone());
    call!(c, &bob, restore_repository, key);
    assert!(list(&mut c, &bob, &repo).await.is_empty());
}

async fn receive(listener: &TcpListener, event: &Event, secret: &str, fail: bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut stream = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                assert!(Instant::now() < deadline, "missing event {}", event.id);
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            Err(e) => panic!("{e}"),
        }
    };
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(&stream);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert!(reader.read_line(&mut headers).unwrap() > 0);
    }
    let header = |name: &str| {
        headers
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .unwrap()
            .1
            .trim()
    };
    assert!(headers.starts_with("POST /events HTTP/1.1\r\n"));
    assert_eq!(header("content-type"), "application/json");
    assert_eq!(header("x-opengit-event"), event.action);
    assert_eq!(
        header("x-opengit-delivery"),
        format!("{}-{}", event.epoch, event.id)
    );
    let mut body = vec![0; header("content-length").parse().unwrap()];
    reader.read_exact(&mut body).unwrap();
    assert_eq!(body, serde_json::to_vec(event).unwrap());
    let signing = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let signature = hex::encode(hmac::sign(&signing, &body).as_ref());
    assert_eq!(header("x-hub-signature-256"), format!("sha256={signature}"));
    let (status, data) = if fail {
        ("503 Unavailable", FAILURE_BODY)
    } else {
        ("204 No Content", "")
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
        data.len()
    )
    .unwrap();
}

async fn wait_delivery(c: &mut Client, owner: &str, event: &Event, status: &str) -> Webhook {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let mut hooks = list(c, owner, &event.repo).await;
        assert_eq!(hooks.len(), 1);
        let hook = hooks.pop().unwrap();
        let delivery = &hook.deliveries[0];
        assert_eq!(delivery.action, event.action);
        assert_eq!(delivery.event, event.id);
        if delivery.status == status {
            return hook;
        }
        assert!(
            Instant::now() < deadline,
            "expected {status}, got {delivery:?}"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

async fn latest(c: &mut Client, owner: &str, repo: &str, action: &str) -> Event {
    let events = call!(
        c,
        owner,
        list_events,
        EventQuery {
            repo: repo.into(),
            ..Default::default()
        }
    );
    assert!(
        !serde_json::to_string(&events)
            .unwrap()
            .contains(SIGNING_KEY)
    );
    events
        .events
        .into_iter()
        .rev()
        .find(|e| e.action == action)
        .unwrap()
}

#[tokio::test]
async fn origin_policy_applies_to_existing_hooks_and_retries() {
    let tmp = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (_server, mut c) = launch_hooks(tmp.path(), &origin).await;
    let owner = activate(&mut c).await;
    let repo = upkeep::create(&mut c, &owner, "live-policy").await;
    let mut spec = input(&repo, &origin);
    spec.events = vec!["issue.created".into()];
    call!(c, &owner, create_webhook, spec.clone());
    let policy = |revision, inherit_webhooks, webhook_origins| DeploymentPatch {
        revision,
        change: Some(deployment_patch::Change::Webhooks(DeploymentWebhooks {
            inherit_webhooks,
            webhook_origins,
        })),
    };

    // 显式空列表应覆盖部署环境中的放行项，已保存的订阅也要使用新策略。
    let disabled = call!(
        c,
        &owner,
        update_deployment_settings,
        policy(0, false, vec![])
    );
    assert!(!disabled.inherit_webhooks && disabled.webhook_origins.is_empty());
    assert_eq!(
        c.create_webhook(req(&owner, spec))
            .await
            .unwrap_err()
            .code(),
        Code::InvalidArgument
    );
    call!(
        c,
        &owner,
        create_issue,
        NewItem {
            repo: repo.clone(),
            title: "blocked".into(),
            ..Default::default()
        }
    );
    let event = latest(&mut c, &owner, &repo, "issue.created").await;
    let blocked = wait_delivery(&mut c, &owner, &event, "retrying").await;
    assert_eq!(blocked.deliveries[0].error, "target_blocked");
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);

    // 无需重建订阅或重启服务，同一条事件在重试时应按新策略投递。
    let allowed = call!(
        c,
        &owner,
        update_deployment_settings,
        policy(disabled.revision, false, vec![origin.clone()])
    );
    assert_eq!(allowed.webhook_origins, from_ref(&origin));
    receive(&listener, &event, SIGNING_KEY, false).await;
    let sent = wait_delivery(&mut c, &owner, &event, "success").await;
    assert!(sent.deliveries[0].attempts >= 2);
    let restored = call!(
        c,
        &owner,
        update_deployment_settings,
        policy(allowed.revision, true, vec![])
    );
    assert!(restored.inherit_webhooks);
    assert_eq!(restored.webhook_origins, [origin]);
}

#[tokio::test]
async fn signed_push_retries_after_restart_and_respects_subscription_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let data = root.join("data");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (server, mut c) = launch_hooks(&data, &origin).await;
    let owner = activate(&mut c).await;
    let repo = call!(
        c,
        &owner,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    )
    .id;
    let hook = call!(c, &owner, create_webhook, input(&repo, &origin));
    let issue = |title: &str| NewItem {
        repo: repo.clone(),
        title: title.into(),
        ..Default::default()
    };
    call!(c, &owner, create_issue, issue("filtered"));
    assert_eq!(list(&mut c, &owner, &repo).await, [hook]);

    let url = format!("opengit://{}/alice/demo", server.1);
    let run = |args: &[&str]| git(root, &server.1, &owner, args, true);
    run(&["init", "-b", "main", "src"]);
    run(&["-C", "src", "commit", "--allow-empty", "-m", "first"]);
    run(&["-C", "src", "push", &url, "main"]);
    let push = latest(&mut c, &owner, &repo, "push").await;
    receive(&listener, &push, SIGNING_KEY, true).await;
    let retrying = wait_delivery(&mut c, &owner, &push, "retrying").await;
    assert_eq!(retrying.deliveries.len(), 1);
    let failed = &retrying.deliveries[0];
    assert_eq!((failed.attempts, failed.http_status), (1, 503));
    assert!(!failed.error.is_empty());
    assert_eq!(failed.next_attempt - failed.updated, 2);
    drop(c);
    drop(server);

    // 读取相同代次和事件号，验证重试的原始字节、投递 ID 和签名完全相同。
    let (_server, mut c) = launch_hooks(&data, &origin).await;
    receive(&listener, &push, SIGNING_KEY, false).await;
    let done = wait_delivery(&mut c, &owner, &push, "success").await;
    assert_eq!(done.deliveries.len(), 1);
    let delivered = &done.deliveries[0];
    assert_eq!((delivered.attempts, delivered.http_status), (2, 204));
    assert!(delivered.error.is_empty() && delivered.next_attempt == 0);

    let mut change = edit(&done);
    change.events = vec!["issue.created".into()];
    change.active = false;
    let paused = call!(c, &owner, update_webhook, change);
    call!(c, &owner, create_issue, issue("paused"));
    assert_eq!(list(&mut c, &owner, &repo).await, from_ref(&paused));
    let mut resume = edit(&paused);
    resume.active = true;
    call!(c, &owner, update_webhook, resume);
    call!(c, &owner, create_issue, issue("resumed"));
    let resumed = latest(&mut c, &owner, &repo, "issue.created").await;
    receive(&listener, &resumed, SIGNING_KEY, true).await;
    let pending = wait_delivery(&mut c, &owner, &resumed, "retrying").await;
    assert_eq!(pending.deliveries.len(), 2);

    // 轮换密钥时取消旧的待重试事件，已完成的投递结果保留。
    let mut rotate = edit(&pending);
    rotate.secret = "new-key-12345678".into();
    rotate.events.clear();
    let rotated = call!(c, &owner, update_webhook, rotate.clone());
    assert_eq!(rotated.deliveries, done.deliveries);
    call!(c, &owner, create_issue, issue("after rotation"));
    let fresh = latest(&mut c, &owner, &repo, "issue.created").await;
    receive(&listener, &fresh, &rotate.secret, false).await;
    let current = wait_delivery(&mut c, &owner, &fresh, "success").await;
    assert_eq!(current.deliveries.len(), 2);
    assert_eq!(current.deliveries[0].attempts, 1);
    call!(c, &owner, delete_webhook, key(&current));
    call!(c, &owner, create_issue, issue("deleted"));
    assert!(list(&mut c, &owner, &repo).await.is_empty());
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}

#[tokio::test]
async fn restore_disables_webhooks_until_rekeyed() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("data");
    let backup = tmp.path().join("backup");
    let dest = tmp.path().join("restore");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (server, mut c) = launch_hooks(&data, &origin).await;
    let owner = activate(&mut c).await;
    let repo = upkeep::create(&mut c, &owner, "restore-hooks").await;
    let mut spec = input(&repo, &origin);
    spec.events = vec!["issue.created".into()];
    let hook = call!(c, &owner, create_webhook, spec);
    assert!(hook.active && !hook.needs_secret);
    let issue = |title: &str| NewItem {
        repo: repo.clone(),
        title: title.into(),
        ..Default::default()
    };
    call!(c, &owner, create_issue, issue("delivered"));
    let first = latest(&mut c, &owner, &repo, "issue.created").await;
    receive(&listener, &first, SIGNING_KEY, false).await;
    wait_delivery(&mut c, &owner, &first, "success").await;
    call!(c, &owner, create_issue, issue("awaiting retry"));
    let pending = latest(&mut c, &owner, &repo, "issue.created").await;
    receive(&listener, &pending, SIGNING_KEY, true).await;
    let before = wait_delivery(&mut c, &owner, &pending, "retrying").await;
    assert_eq!(before.deliveries.len(), 2);
    let saved = call!(
        c,
        &owner,
        update_deployment_settings,
        DeploymentPatch {
            revision: 0,
            change: Some(deployment_patch::Change::Webhooks(
                DeploymentWebhooks::default()
            )),
        }
    );
    assert!(!saved.inherit_webhooks && saved.webhook_origins.is_empty());
    drop(c);
    drop(server);

    let master = fs::read(data.join("webhook.key")).unwrap();
    assert_eq!(master.len(), 32);
    for (op, path) in [("backup", &data), ("restore", &dest), ("verify", &dest)] {
        let mut cmd = Command::new(SERVER);
        if path == &dest {
            restored_database(&mut cmd);
        }
        assert!(
            cmd.env("OPENGIT_DATA", path)
                .env("OPENGIT_RECOVERY_TOKEN", SECRET)
                .arg(op)
                .arg(&backup)
                .status()
                .unwrap()
                .success(),
            "{op}"
        );
    }
    // 快照可包含订阅密文，不得携带卷密钥或明文签名密钥。
    assert!(!backup.join("webhook.key").exists());
    assert!(!dest.join("webhook.key").exists());
    for name in ["meta.db", "manifest.json"] {
        let bytes = fs::read(backup.join(name)).unwrap();
        for value in [master.as_slice(), SIGNING_KEY.as_bytes()] {
            assert!(!bytes.windows(value.len()).any(|w| w == value));
        }
    }

    let (_server, mut c) = launch_hooks(&dest, &origin).await;
    let deployment = call!(c, SECRET, get_deployment_settings, Empty {});
    assert_eq!(deployment.revision, 0);
    assert!(deployment.inherit_webhooks);
    assert_eq!(deployment.webhook_origins, [origin]);
    let restored = list(&mut c, SECRET, &repo).await;
    let [paused] = restored.as_slice() else {
        panic!("expected one restored subscription")
    };
    assert_eq!(paused.id, hook.id);
    assert_eq!(paused.url, hook.url);
    assert_eq!(paused.events, hook.events);
    assert!(paused.version > hook.version);
    assert!(!paused.active && paused.needs_secret && paused.deliveries.is_empty());
    let mut resume = edit(paused);
    resume.active = true;
    assert_eq!(
        c.update_webhook(req(SECRET, resume.clone()))
            .await
            .unwrap_err()
            .code(),
        Code::FailedPrecondition
    );
    call!(c, SECRET, create_issue, issue("still paused"));
    assert_eq!(list(&mut c, SECRET, &repo).await, restored);
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);

    let replacement = "replacement-test-key";
    resume.secret = replacement.into();
    let active = call!(c, SECRET, update_webhook, resume);
    assert!(active.active && !active.needs_secret && active.deliveries.is_empty());
    assert!(fs::read(dest.join("webhook.key")).unwrap() != master);
    call!(c, SECRET, create_issue, issue("new epoch"));
    let fresh = latest(&mut c, SECRET, &repo, "issue.created").await;
    assert_ne!(fresh.epoch, first.epoch);
    receive(&listener, &fresh, replacement, false).await;
    let delivered = wait_delivery(&mut c, SECRET, &fresh, "success").await;
    assert_eq!(delivered.deliveries.len(), 1);
    assert_eq!(delivered.deliveries[0].attempts, 1);
}
