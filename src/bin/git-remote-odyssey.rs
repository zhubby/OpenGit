// [INPUT]: Git remote helper 标准输入、受信端点与 Git 凭证
// [OUTPUT]: Git connect 双向会话
// [POS]: 握手完成后只将 Git 协议字节写入标准输出
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Context, Result, ensure};
use odyssey::api::{Frame, odyssey_client::OdysseyClient};
use std::{
    env,
    io::{self, BufRead, Read, Write},
    process::{Command, Stdio},
};
use tonic::transport::{Certificate, Channel, ClientTlsConfig};

fn credential(host: &str, repo: &str) -> Result<String> {
    if let Ok(token) = env::var("ODYSSEY_TOKEN") {
        ensure!(
            env::var("ODYSSEY_HOST").as_deref() == Ok(host),
            "set ODYSSEY_HOST to the trusted host:port"
        );
        return Ok(token);
    }
    let mut child = Command::new("git")
        .args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    write!(
        child.stdin.take().unwrap(),
        "protocol=odyssey\nhost={host}\npath={repo}\n\n"
    )?;
    let result = child.wait_with_output()?;
    ensure!(result.status.success(), "git credential failed");
    String::from_utf8(result.stdout)?
        .lines()
        .find_map(|s| s.strip_prefix("password=").map(str::to_string))
        .context("missing credential")
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let url = env::args()
        .nth(2)
        .or_else(|| env::args().nth(1))
        .context("missing URL")?;
    let (host, repo) = url
        .strip_prefix("odyssey://")
        .and_then(|s| s.split_once('/'))
        .context("expected odyssey://host/owner/name")?;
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
    let plain = env::var("ODYSSEY_PLAINTEXT").as_deref() == Ok("1");
    if plain {
        ensure!(
            host.parse::<std::net::SocketAddr>()?.ip().is_loopback(),
            "plaintext limited to loopback"
        );
    }
    let mut endpoint =
        Channel::from_shared(format!("{}://{host}", if plain { "http" } else { "https" }))?;
    if !plain {
        let mut tls = ClientTlsConfig::new().with_native_roots();
        if let Some(path) = env::var_os("ODYSSEY_CA") {
            tls = tls.ca_certificate(Certificate::from_pem(std::fs::read(path)?));
        }
        endpoint = endpoint.tls_config(tls)?;
    }
    let mut client = OdysseyClient::new(endpoint.connect().await?);
    let (tx, rx) = tokio::sync::mpsc::channel(8);
    tx.send(Frame {
        push,
        repo: repo.to_string(),
        ..Default::default()
    })
    .await?;
    let mut req = tonic::Request::new(tokio_stream::wrappers::ReceiverStream::new(rx));
    let mut auth = format!("Bearer {}", credential(host, repo)?)
        .parse::<tonic::metadata::AsciiMetadataValue>()?;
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
