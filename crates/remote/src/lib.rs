// [INPUT]: 新旧 Git 远端地址、受信端点与同一前缀下的凭证
// [OUTPUT]: Git connect 双向会话
// [POS]: 查询 Git 凭证前移除环境密钥，握手完成后只将 Git 协议字节写入标准输出
// [PROTOCOL]: Update this header on change, then check AGENTS.md

pub mod client;
use anyhow::{Context, Result, ensure};
use client::{Server, Session};
use opengit_proto::api::{Frame, open_git_client::OpenGitClient};
use std::{
    env,
    io::{self, BufRead, Read, Write},
    process::Stdio,
};

fn credential(protocol: &str, prefix: &str, host: &str, repo: &str) -> Result<String> {
    if let Ok(token) = env::var(format!("{prefix}_TOKEN")) {
        ensure!(
            env::var(format!("{prefix}_HOST")).as_deref() == Ok(host),
            "set {prefix}_HOST to the trusted host:port"
        );
        return Ok(token);
    }
    let mut child = client::git_command()
        .args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    write!(
        child.stdin.take().unwrap(),
        "protocol={protocol}\nhost={host}\npath={repo}\n\n"
    )?;
    let result = child.wait_with_output()?;
    ensure!(result.status.success(), "git credential failed");
    String::from_utf8(result.stdout)?
        .lines()
        .find_map(|s| s.strip_prefix("password=").map(str::to_string))
        .context("missing credential")
}

#[tokio::main(flavor = "current_thread")]
pub async fn run() -> Result<()> {
    let url = env::args()
        .nth(2)
        .or_else(|| env::args().nth(1))
        .context("missing URL")?;
    let (protocol, location) = url.split_once("://").context("missing protocol")?;
    ensure!(
        matches!(protocol, "opengit" | "odyssey"),
        "invalid protocol"
    );
    let (host, repo) = location
        .split_once('/')
        .context("expected opengit://host/owner/name")?;
    ensure!(
        !host.is_empty()
            && host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
            && repo
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/.-_".contains(&b)),
        "invalid remote"
    );
    let mut stdin = io::stdin().lock();
    let push = loop {
        let mut line = String::new();
        if stdin.read_line(&mut line)? == 0 {
            return Ok(());
        }
        match line.trim() {
            "capabilities" => println!("connect\n"),
            "connect git-upload-pack" => break false,
            "connect git-receive-pack" => break true,
            "" => return Ok(()),
            _ => anyhow::bail!("unsupported git service"),
        }
        io::stdout().flush()?;
    };
    drop(stdin);
    // 整组选择凭证和信任设置，禁止混用新主机与旧令牌。
    let legacy = protocol == "odyssey";
    let prefix = if legacy
        && !["HOST", "TOKEN", "PLAINTEXT", "CA"]
            .iter()
            .any(|k| env::var_os(format!("OPENGIT_{k}")).is_some())
    {
        "ODYSSEY"
    } else {
        "OPENGIT"
    };
    // 只向与登录记录完全相同的主机发送本地凭证。旧协议沿用原凭证来源。
    let login =
        if !legacy && env::var_os("OPENGIT_TOKEN").is_none() && client::session_path().is_ok() {
            Session::load()?.filter(|s| s.server.host == host)
        } else {
            None
        };
    let (server, saved) = if let Some(session) = login {
        (session.server, Some(session.token))
    } else {
        (
            Server {
                host: host.to_owned(),
                plaintext: env::var(format!("{prefix}_PLAINTEXT")).as_deref() == Ok("1"),
                ca: env::var_os(format!("{prefix}_CA")).map(Into::into),
            },
            None,
        )
    };
    let channel = tower::ServiceBuilder::new()
        .map_request(move |mut request: http::Request<tonic::body::Body>| {
            if legacy {
                *request.uri_mut() = http::Uri::from_static("/odyssey.v1.Odyssey/Git");
            }
            request
        })
        .service(server.connect().await?);
    let mut client = OpenGitClient::new(channel);
    let (tx, rx) = tokio::sync::mpsc::channel(8);
    tx.send(Frame {
        push,
        repo: repo.to_string(),
        ..Default::default()
    })
    .await?;
    let mut req = tonic::Request::new(tokio_stream::wrappers::ReceiverStream::new(rx));
    let token = match saved {
        Some(t) => t,
        None => credential(protocol, prefix, host, repo)?,
    };
    let mut auth = format!("Bearer {token}").parse::<tonic::metadata::AsciiMetadataValue>()?;
    auth.set_sensitive(true);
    req.metadata_mut().insert("authorization", auth);
    let mut output = client.git(req).await?.into_inner();
    ensure!(
        output.message().await?.is_some_and(|f| f.ready),
        "not ready"
    );
    println!();
    io::stdout().flush()?;
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut buf = [0u8; 65536];
        while let Ok(n) = input.read(&mut buf) {
            if n == 0
                || tx
                    .blocking_send(Frame {
                        data: buf[..n].to_vec(),
                        ..Default::default()
                    })
                    .is_err()
            {
                break;
            }
        }
    });
    let mut stdout = io::stdout().lock();
    while let Some(frame) = output.message().await? {
        stdout.write_all(&frame.data)?;
        stdout.flush()?;
    }
    Ok(())
}
