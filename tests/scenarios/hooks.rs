// [INPUT]: 独立 OpenGit 进程、仓库事件、受限令牌和本地 HTTP 阻塞式接收器
// [OUTPUT]: 精确过滤、游标持久化、补投去重标识、拒绝错误来源和代次的回归
// [POS]: 通过真实 og 命令及回环请求核对送达内容和本地状态，无外部依赖
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;
use std::{
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    time::{Duration, Instant},
};

#[derive(Debug, PartialEq)]
struct Receipt {
    delivery: String,
    signature: String,
    body: Vec<u8>,
}

fn receive(mut stream: TcpStream, response: &str) -> Receipt {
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
    assert_eq!(header("x-opengit-event"), "issue.created");
    let mut body = vec![0; header("content-length").parse().unwrap()];
    reader.read_exact(&mut body).unwrap();
    write!(
        stream,
        "HTTP/1.1 {response}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    Receipt {
        body,
        delivery: header("x-opengit-delivery").to_owned(),
        signature: header("x-hub-signature-256").to_owned(),
    }
}

#[tokio::test]
async fn filtered_delivery_and_replay() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let (server, mut c) = start(&root.join("data")).await;
    let owner = activate(&mut c).await;
    let repo = call!(
        c,
        &owner,
        create_repository,
        NewRepo {
            name: "demo".into(),
            ..Default::default()
        }
    );
    let first = NewItem {
        repo: repo.id.clone(),
        title: "first".into(),
        ..Default::default()
    };
    call!(c, &owner, create_issue, first.clone());
    // 全局事件编号在两条工单事件之间留有其他仓库的空洞。
    let other = call!(
        c,
        &owner,
        create_repository,
        NewRepo {
            name: "private".into(),
            ..Default::default()
        }
    );
    let gap = call!(
        c,
        &owner,
        list_events,
        EventQuery {
            repo: other.id,
            ..Default::default()
        }
    )
    .events[0]
        .id;
    for title in ["second", "third"] {
        call!(
            c,
            &owner,
            create_issue,
            NewItem {
                title: title.into(),
                ..first.clone()
            }
        );
    }
    let events = call!(
        c,
        &owner,
        list_events,
        EventQuery {
            repo: repo.id.clone(),
            ..Default::default()
        }
    );
    let [created, one, two, three] = events.events.as_slice() else {
        panic!("expected repo creation and three issues")
    };
    assert!(one.id < gap && gap < two.id);
    let spec = TokenSpec {
        repo: repo.id,
        role: 1,
        scopes: vec!["events:read".into()],
        ..Default::default()
    };
    let token = call!(c, &owner, mint_token, spec.clone()).token;
    let denied = call!(
        c,
        &owner,
        mint_token,
        TokenSpec {
            scopes: vec!["issues:read".into()],
            ..spec
        }
    )
    .token;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/events", listener.local_addr().unwrap());
    let key = "test-delivery-secret";
    fs::write(root.join("key"), key).unwrap();
    let path = root.join("cursor.json");
    let progress = || -> Value {
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains(key) && !text.contains(&token));
        serde_json::from_str(&text).unwrap()
    };
    let run = |auth: &str, args: &[&str], response: Option<&str>| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_og"))
            .current_dir(root)
            .env_clear()
            .env("HOME", root)
            .env("OPENGIT_HOST", &server.1)
            .env("OPENGIT_TOKEN", auth)
            .env("OPENGIT_PLAINTEXT", "1")
            .args([
                "--json",
                "-R",
                "alice/demo",
                "webhook",
                &url,
                "--secret-file",
                "key",
                "--state",
                "cursor.json",
                "--retries",
                "0",
            ])
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut receipt = None;
        let until = Instant::now() + Duration::from_secs(15);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() > until {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("webhook timed out for {args:?}");
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    assert!(receipt.is_none());
                    receipt = Some(receive(stream, response.expect("unexpected delivery")));
                }
                Err(err) if err.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(err) => panic!("{err}"),
            }
        }
        let out = child.wait_with_output().unwrap();
        let stderr = String::from_utf8(out.stderr).unwrap();
        let stdout = String::from_utf8(out.stdout).unwrap();
        for private in [key, auth] {
            assert!(!stderr.contains(private) && !stdout.contains(private));
        }
        assert_eq!(
            out.status.success(),
            response == Some("204 No Content"),
            "{args:?} {stderr}"
        );
        assert_eq!(receipt.is_some(), response.is_some());
        receipt
    };
    let filters = ["--event", "issue.created", "--event", "push"];
    let live = [&filters[..], &["--once"]].concat();
    let replay = |auth: &str, id: i64, status: Option<&str>| {
        run(
            auth,
            &[&filters[..], &["--replay", &id.to_string()]].concat(),
            status,
        )
    };
    replay(&token, one.id, None);
    assert!(!path.exists());
    run(&token, &["--event", "issue.*", "--once"], None);
    assert!(!path.exists());
    let failed = run(&token, &live, Some("503 Unavailable")).unwrap();
    let after_error = progress();
    assert_eq!(after_error["after"], created.id);
    assert_eq!(after_error["epoch"], events.epoch);
    assert_eq!(after_error["history"][0]["event"], one.id);
    let ok = Some("204 No Content");
    let first = run(
        &token,
        &[
            "--event",
            "push",
            "--event",
            "issue.created",
            "--event",
            "push",
            "--once",
        ],
        ok,
    )
    .unwrap();
    assert_eq!(first, failed);
    assert_eq!(first.delivery, format!("{}-{}", events.epoch, one.id));
    assert_eq!(
        serde_json::from_slice::<Value>(&first.body).unwrap()["id"],
        one.id
    );
    let second = run(&token, &live, ok).unwrap();
    assert_eq!(second.delivery, format!("{}-{}", events.epoch, two.id));
    let before = progress();
    run(&token, &["--event", "issue.created", "--once"], None);
    replay(&token, created.id, None);
    replay(&token, gap, None);
    replay(&token, 0, None);
    replay(&token, three.id + 1000, None);
    replay(&denied, one.id, None);
    assert_eq!(progress(), before);
    let mut stale = before.clone();
    stale["epoch"] = "prior-epoch".into();
    fs::write(&path, stale.to_string()).unwrap();
    replay(&token, one.id, None);
    assert_eq!(progress(), stale);
    fs::write(&path, before.to_string()).unwrap();
    assert_eq!(
        replay(&token, one.id, Some("503 Unavailable")).unwrap(),
        first
    );
    assert_eq!(progress()["after"], two.id);
    assert_eq!(replay(&token, one.id, ok).unwrap(), first);
    let after = progress();
    assert_eq!(after["after"], two.id);
    assert_eq!(after["history"][3]["success"], false);
    assert_eq!(after["history"][4]["replay"], true);
    let third = run(&token, &live, ok).unwrap();
    assert_eq!(third.delivery, format!("{}-{}", events.epoch, three.id));
    assert_eq!(progress()["after"], three.id);
}
