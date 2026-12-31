// [INPUT]: 终端参数、主机绑定凭证与 OpenGit gRPC 客户端
// [OUTPUT]: og 控制台命令、Git 快照与导入客户端，文本或 JSON 输出、带请求标识的诊断和退出码
// [POS]: 统一请求鉴权与错误处理，领域模块只构造协议消息
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Context, Result, bail, ensure};
use clap::{Args, Parser, Subcommand};
use opengit_proto::api::{open_git_client::OpenGitClient, *};
use opengit_remote::client::{Server, Session};
use serde::Serialize;
use serde_json::json;
use std::{
    io::{self, Write},
    path::PathBuf,
    process::ExitCode,
};
use tonic::{Request, transport::Channel};

macro_rules! rpc {
    ($cx:ident,$op:ident,$msg:expr) => {{
        let req = $cx.request($msg)?;
        $cx.api.$op(req).await?.into_inner()
    }};
}

mod account;
mod admin;
mod api;
mod auth;
mod code;
mod delivery;
mod forum;
mod history;
pub mod import_git;
mod import_lfs;
mod import_state;
pub mod import_worker;
mod items;
mod metrics;
mod mirror;
mod project;
mod release;
mod repo;
mod search;
mod state;
mod wiki;

#[derive(Parser)]
#[command(
    name = "og",
    version,
    about = "OpenGit 命令行客户端",
    after_help = "示例\n  og auth login --host git.example.com:50051 --with-token < token.txt\n  og repo create demo --add-readme\n  og issue list -R alice/demo --json\n  og mr create -t 修复问题 --head fix"
)]
struct Cli {
    #[command(flatten)]
    options: Options,
    #[command(subcommand)]
    command: Command,
}

#[derive(Args)]
struct Options {
    /// gRPC 服务地址，默认使用登录记录或 OPENGIT_HOST
    #[arg(
        long,
        visible_alias = "hostname",
        global = true,
        value_name = "HOST:PORT"
    )]
    host: Option<String>,
    /// 仅回环 IP 可使用明文
    #[arg(long, global = true, conflicts_with = "ca")]
    plaintext: bool,
    /// 信任的 CA 证书文件
    #[arg(long, global = true)]
    ca: Option<PathBuf>,
    /// 指定仓库，默认读取 Git origin
    #[arg(short = 'R', long, global = true, value_name = "OWNER/REPO")]
    repo: Option<String>,
    /// 将结果以 JSON 写到标准输出
    #[arg(long, global = true)]
    json: bool,
}

#[derive(Subcommand)]
enum Command {
    /// 将仓库事件签名后发送到 Webhook
    Webhook(delivery::Webhook),
    /// 使用加密 SMTP 转发仓库事件
    Email(delivery::Email),
    /// 离线查看镜像或通知任务的执行历史
    TaskStatus { state: PathBuf },
    /// 按内置描述符调用一元 gRPC 接口
    Api(api::Call),
    /// 实例统计、审计、账号和配额
    #[command(subcommand)]
    Admin(admin::Action),
    /// 分支操作和引用保护
    #[command(subcommand)]
    Branch(code::Branch),
    /// 查询当前版本、代码和文件
    #[command(subcommand)]
    Code(code::Code),
    /// 查看提交或检查签名
    #[command(subcommand)]
    Commit(code::CommitAction),
    /// 比较两个版本
    Compare {
        base: String,
        head: String,
        #[arg(long)]
        path: Option<String>,
    },
    /// 查看、添加和撤销仓库部署公钥
    #[command(subcommand)]
    DeployKey(admin::Deploy),
    /// 激活、登录、查看当前账号和退出
    #[command(subcommand)]
    Auth(auth::Action),
    /// 查看服务版本和就绪状态
    #[command(visible_alias = "status")]
    Health,
    /// 创建、克隆或管理仓库
    #[command(subcommand)]
    Repo(repo::Action),
    /// 管理跨仓项目、看板列和 Issue/MR 卡片
    #[command(subcommand)]
    Project(project::Action),
    /// 执行和管理保存的代码搜索
    #[command(subcommand)]
    Search(search::Action),
    /// 仓库讨论、分类、回复与答案
    #[command(subcommand)]
    Discussion(forum::Action),
    /// Wiki 页面、历史和导出
    #[command(subcommand)]
    Wiki(wiki::Action),
    /// 查看、创建和更新 Issue
    #[command(subcommand)]
    Issue(items::Issue),
    /// 创建、评审和合并 MR
    #[command(subcommand, visible_alias = "pr")]
    Mr(items::Mr),
    /// 创建版本、发布草稿和传输附件
    #[command(subcommand)]
    Release(release::Action),
    /// 组织与成员
    #[command(subcommand)]
    Org(account::Organization),
    /// 登记、列出和撤销 SSH 公钥
    #[command(subcommand)]
    SshKey(account::Ssh),
    /// 查看通知或标记已读
    #[command(subcommand)]
    Notifications(account::InboxAction),
}

struct Client {
    api: OpenGitClient<Channel>,
    channel: Channel,
    session: Session,
    options: Options,
}

impl Client {
    fn request<T>(&self, msg: T) -> Result<Request<T>> {
        ensure!(!self.session.token.is_empty(), "请先执行 og auth login");
        let mut auth = format!("Bearer {}", self.session.token)
            .parse::<tonic::metadata::AsciiMetadataValue>()
            .context("令牌格式无效")?;
        auth.set_sensitive(true);
        let mut req = Request::new(msg);
        req.metadata_mut().insert("authorization", auth);
        Ok(req)
    }

    fn show(&self, data: &impl Serialize, text: impl std::fmt::Display) -> Result<()> {
        self.options.print(data, text)
    }
    fn list<T: Serialize>(
        &self,
        rows: &[T],
        header: &str,
        format: impl Fn(&T) -> String,
    ) -> Result<()> {
        if self.options.json {
            return self.show(&rows, "");
        }
        let mut text = header.to_string();
        for item in rows {
            text.push('\n');
            text.push_str(&format(item).replace(['\r', '\n'], " "));
        }
        self.show(&(), text)
    }
}

impl Options {
    fn print(&self, data: &impl Serialize, text: impl std::fmt::Display) -> Result<()> {
        let mut out = io::stdout().lock();
        if self.json {
            serde_json::to_writer(&mut out, data)?;
        } else {
            write!(out, "{}", safe_text(&text.to_string()))?;
        }
        writeln!(out)?;
        Ok(())
    }
}

fn safe_text(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect()
}

pub fn run() -> ExitCode {
    let cli = Cli::parse();
    match execute(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            if let Some(status) = e.downcast_ref::<tonic::Status>() {
                let trace = status
                    .metadata()
                    .get("x-request-id")
                    .and_then(|id| id.to_str().ok())
                    .filter(|id| {
                        (1..=96).contains(&id.len())
                            && id
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                    })
                    .map(|id| format!(" · request_id={id}"))
                    .unwrap_or_default();
                eprintln!(
                    "og: {:?} · {}{trace}",
                    status.code(),
                    safe_text(status.message())
                );
                if status.code() == tonic::Code::Unauthenticated {
                    return ExitCode::from(4);
                }
            } else if e
                .downcast_ref::<io::Error>()
                .is_some_and(|err| err.kind() == io::ErrorKind::BrokenPipe)
            {
                return ExitCode::SUCCESS;
            } else {
                eprintln!("og: {}", safe_text(&format!("{e:#}")));
            }
            ExitCode::FAILURE
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn execute(Cli { options, command }: Cli) -> Result<()> {
    if let Command::TaskStatus { state } = command {
        return state::status(&options, &state);
    }
    if let Command::Auth(action) = command {
        return auth::run(options, action).await;
    }
    let anonymous = matches!(command, Command::Health)
        || matches!(&command, Command::Api(call) if call.anonymous());
    let mut cx = auth::connect(options, anonymous).await?;
    match command {
        Command::Webhook(x) => delivery::webhook(&mut cx, x).await,
        Command::Email(x) => delivery::email(&mut cx, x).await,
        Command::TaskStatus { .. } => unreachable!(),
        Command::Api(x) => api::run(&cx, x).await,
        Command::Admin(x) => admin::run(&mut cx, x).await,
        Command::Branch(x) => code::branch(&mut cx, x).await,
        Command::Code(x) => code::run(&mut cx, x).await,
        Command::Commit(x) => code::commit(&mut cx, x).await,
        Command::Compare { base, head, path } => {
            code::compare(&mut cx, base, head, path.unwrap_or_default()).await
        }
        Command::DeployKey(x) => admin::deploy(&mut cx, x).await,
        Command::Health => {
            let health = cx.api.health(Empty {}).await?.into_inner();
            cx.show(
                &health,
                format!("OpenGit {} · ready={}", health.version, health.ready),
            )
        }
        Command::Repo(x) => repo::run(&mut cx, x).await,
        Command::Project(x) => project::run(&mut cx, x).await,
        Command::Discussion(x) => forum::run(&mut cx, x).await,
        Command::Wiki(x) => wiki::run(&mut cx, x).await,
        Command::Search(x) => search::run(&mut cx, x).await,
        Command::Issue(x) => items::issue(&mut cx, x).await,
        Command::Mr(x) => items::mr(&mut cx, x).await,
        Command::Release(x) => release::run(&mut cx, x).await,
        Command::Org(x) => account::org(&mut cx, x).await,
        Command::SshKey(x) => account::ssh(&mut cx, x).await,
        Command::Notifications(x) => account::inbox(&mut cx, x).await,
        Command::Auth(_) => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;
    #[test]
    fn command_tree_is_consistent() {
        Cli::command().debug_assert();
    }
}
