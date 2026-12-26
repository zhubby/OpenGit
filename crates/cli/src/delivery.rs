// [INPUT]: 仓库订阅或按游标读取的指定历史事件、精确事件类型、独立通知密钥与通知或指标投递地址
// [OUTPUT]: 受限 HTTP 客户端、有签名的 Webhook 或 TLS 邮件、可续读的本地投递及单条重投记录
// [POS]: 受信客户端推进成功或过滤掉的事件游标，重投保留原游标。服务进程不连接外部目标
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{
    state::{Delivery, State},
    *,
};
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::Mailbox,
    transport::smtp::{
        authentication::Credentials,
        client::{Certificate, Tls, TlsParameters},
    },
};
use reqwest::{Url, redirect::Policy};
use ring::hmac;
use std::{net::IpAddr, path::Path, time::Duration};

#[derive(Args)]
struct Options {
    /// 仅用于投递目标的私有 CA 证书
    #[arg(long)]
    delivery_ca: Option<PathBuf>,
    /// 此任务独占的本地状态文件
    #[arg(long)]
    state: PathBuf,
    /// 每次投递失败后的重试次数
    #[arg(long,default_value_t=3,value_parser=clap::value_parser!(u8).range(0..=10))]
    retries: u8,
    /// 发送一条事件后退出。没有新事件时继续等待
    #[arg(long)]
    once: bool,
}

#[derive(Args)]
pub(super) struct Webhook {
    /// HTTPS 目标地址。仅允许回环 IP 使用 HTTP
    url: String,
    /// HMAC 密钥文件（至少 16 字节）
    #[arg(long)]
    secret_file: PathBuf,
    /// 只投递指定的事件类型（精确匹配，可重复）
    #[arg(long, value_name = "ACTION")]
    event: Vec<String>,
    /// 在原任务的代次内重投指定事件，保留原订阅游标
    #[arg(long, value_name = "ID", value_parser = clap::value_parser!(i64).range(1..))]
    replay: Option<i64>,
    #[command(flatten)]
    options: Options,
}

#[derive(Args)]
pub(super) struct Email {
    /// SMTP 域名，使用隐式 TLS
    #[arg(long)]
    smtp: String,
    #[arg(long, default_value_t = 465)]
    port: u16,
    #[arg(long)]
    from: String,
    #[arg(long)]
    to: String,
    #[arg(long)]
    username: String,
    #[arg(long)]
    password_file: PathBuf,
    #[command(flatten)]
    options: Options,
}

fn secret(path: &Path) -> Result<String> {
    use std::io::Read;
    let mut data = String::new();
    std::fs::File::open(path)?
        .take(8193)
        .read_to_string(&mut data)?;
    let value = data.trim_end_matches(['\r', '\n']);
    ensure!(data.len() <= 8192 && !value.is_empty(), "密钥为空或超长");
    Ok(value.to_owned())
}

pub(super) fn endpoint(value: &str) -> Result<Url> {
    let url = Url::parse(value).context("投递地址无效")?;
    let host = url.host_str().context("缺少主机")?;
    let local = host
        .trim_matches(['[', ']'])
        .parse::<IpAddr>()
        .is_ok_and(|ip| ip.is_loopback());
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && local),
        "投递必须使用 HTTPS，回环 IP 可用 HTTP"
    );
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "投递 URL 不允许包含凭证、查询或片段"
    );
    Ok(url)
}

pub(super) fn http_client(ca: Option<&Path>) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(20));
    if let Some(path) = ca {
        builder =
            builder.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(path)?)?);
    }
    Ok(builder.build()?)
}

trait Target {
    async fn send(&self, event: &Event) -> Result<()>;
}

struct Hook {
    client: reqwest::Client,
    key: hmac::Key,
    url: Url,
}
impl Target for Hook {
    async fn send(&self, event: &Event) -> Result<()> {
        let body = serde_json::to_vec(event)?;
        let signature = hex::encode(hmac::sign(&self.key, &body).as_ref());
        let response = self
            .client
            .post(self.url.clone())
            .header("Content-Type", "application/json")
            .header("X-OpenGit-Event", &event.action)
            .header(
                "X-OpenGit-Delivery",
                format!("{}-{}", event.epoch, event.id),
            )
            .header("X-Hub-Signature-256", format!("sha256={signature}"))
            .body(body)
            .send()
            .await
            .map_err(|e| e.without_url())
            .context("Webhook 连接失败")?;
        ensure!(
            response.status().is_success(),
            "Webhook 返回 HTTP {}",
            response.status().as_u16()
        );
        Ok(())
    }
}

pub(super) async fn webhook(cx: &mut Client, mut args: Webhook) -> Result<()> {
    for action in &args.event {
        ensure!(
            (1..=128).contains(&action.len())
                && action
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')),
            "请提供完整的事件类型，如 issue.created"
        );
    }
    args.event.sort_unstable();
    args.event.dedup();
    let url = endpoint(&args.url)?;
    let secret = secret(&args.secret_file)?;
    ensure!(secret.len() >= 16, "HMAC 密钥至少 16 字节");
    let target = Hook {
        client: http_client(args.options.delivery_ca.as_deref())?,
        key: hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
        url,
    };
    deliver(
        cx,
        args.options,
        target.url.as_str(),
        &target,
        &args.event,
        args.replay,
    )
    .await
}

struct Mail {
    client: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
    to: Mailbox,
}

impl Target for Mail {
    async fn send(&self, event: &Event) -> Result<()> {
        let message = Message::builder()
            .from(self.from.clone())
            .to(self.to.clone())
            .subject(format!("[OpenGit] {} {}", event.repo, event.action))
            .body(serde_json::to_string_pretty(event)?)?;
        self.client
            .send(message)
            .await
            .map_err(|_| anyhow::anyhow!("SMTP 发送失败"))?;
        Ok(())
    }
}

pub(super) async fn email(cx: &mut Client, args: Email) -> Result<()> {
    let mut client = AsyncSmtpTransport::<Tokio1Executor>::relay(&args.smtp)?;
    if let Some(path) = &args.options.delivery_ca {
        let tls = TlsParameters::builder(args.smtp.clone())
            .add_root_certificate(Certificate::from_pem(&std::fs::read(path)?)?)
            .build()?;
        client = client.tls(Tls::Wrapper(tls));
    }
    let mail = Mail {
        client: client
            .port(args.port)
            .timeout(Some(Duration::from_secs(20)))
            .credentials(Credentials::new(
                args.username,
                secret(&args.password_file)?,
            ))
            .build(),
        from: args.from.parse()?,
        to: args.to.parse()?,
    };
    let target = serde_json::to_string(&(args.smtp, args.port, args.from, args.to))?;
    deliver(cx, args.options, &target, &mail, &[], None).await
}

async fn send(
    cx: &Client,
    state: &mut State,
    target: &impl Target,
    delivery: Delivery<'_>,
    retries: u8,
) -> Result<()> {
    for retry in 0..=retries {
        if retry > 0 {
            state::backoff(retry - 1).await;
        }
        let result = target.send(delivery.event()).await;
        state.record(cx, Some(delivery), retry + 1, &result)?;
        if result.is_ok() || retry == retries {
            return result;
        }
    }
    unreachable!("at least one delivery attempt")
}

async fn deliver(
    cx: &mut Client,
    options: Options,
    destination: &str,
    target: &impl Target,
    actions: &[String],
    replay: Option<i64>,
) -> Result<()> {
    let repo = cx.repository(cx.repo(None)?).await?.id;
    let matches = |event: &Event| actions.is_empty() || actions.contains(&event.action);
    // 空过滤条件沿用 1.3 的任务指纹，避免升级后重发已投递的事件。
    let mut binding = vec!["delivery", &cx.session.server.host, &repo, destination];
    binding.extend(actions.iter().map(String::as_str));
    if replay.is_some() {
        ensure!(options.state.try_exists()?, "重投需要原任务的状态文件");
    }
    let mut state = State::open(options.state, &binding)?;
    if let Some(id) = replay {
        let epoch = &state.progress.epoch;
        ensure!(!epoch.is_empty(), "无法确认原任务的实例代次，请先启动订阅");
        // 事件编号全局分配，其他仓库的编号可能落在本仓库的两个事件之间。
        let page = rpc!(
            cx,
            list_events,
            EventQuery {
                repo: repo.clone(),
                epoch: epoch.clone(),
                after: id - 1,
                limit: 1,
                ..Default::default()
            }
        );
        let event = page.events.first().context("找不到要重投的事件")?;
        ensure!(
            event.repo == repo && event.id == id && event.epoch == *epoch && page.epoch == *epoch,
            "找不到原任务在此仓库中的指定事件"
        );
        ensure!(matches(event), "事件类型不在此任务的过滤范围内");
        return send(
            cx,
            &mut state,
            target,
            Delivery::Replay(event),
            options.retries,
        )
        .await;
    }
    let mut stream = rpc!(
        cx,
        subscribe,
        EventQuery {
            repo: repo.clone(),
            epoch: state.progress.epoch.clone(),
            after: state.progress.after,
            ..Default::default()
        }
    );
    while let Some(event) = stream.message().await? {
        ensure!(
            event.repo == repo
                && event.id > state.progress.after
                && !event.epoch.is_empty()
                && (state.progress.epoch.is_empty() || state.progress.epoch == event.epoch),
            "服务端返回意外的仓库或事件游标"
        );
        if !matches(&event) {
            state.skip(&event)?;
            continue;
        }
        send(
            cx,
            &mut state,
            target,
            Delivery::Live(&event),
            options.retries,
        )
        .await?;
        if options.once {
            return Ok(());
        }
    }
    bail!("订阅已关闭，请用原状态文件重试")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allows_plaintext_only_for_loopback_and_no_url_credentials() {
        for url in [
            "http://127.0.0.1:8080/path",
            "http://[::1]:8080/",
            "https://example.org/",
        ] {
            assert!(endpoint(url).is_ok());
        }
        for url in [
            "http://example.org/",
            "file:///tmp",
            "https://key@example.org/",
            "https://example.org/?token=foo",
        ] {
            assert!(endpoint(url).is_err());
        }
    }
}
