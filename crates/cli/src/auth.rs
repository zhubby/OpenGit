// [INPUT]: 显式地址、账号邮箱、受信环境变量、标准输入与本地登录记录
// [OUTPUT]: 经 Profile 验证的客户端、登录状态、本人账号邮箱和私有邀请或令牌文件
// [POS]: 只在登录命令保存令牌。禁止凭证随目标主机变化
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_remote::client::session_path;
use std::{
    env, fs,
    io::{IsTerminal, Read},
};

#[derive(Subcommand)]
pub(super) enum Action {
    /// 按仓库或角色签发、轮换和撤销令牌
    #[command(subcommand)]
    Token(super::admin::Token),
    /// 使用 OPENGIT_TOKEN 或标准输入登录，覆盖本地登录记录
    Login {
        /// 从标准输入读取令牌
        #[arg(long)]
        with_token: bool,
    },
    /// 激活首个管理员。通过标准输入或 OPENGIT_BOOTSTRAP 提供密钥
    Activate(SignupArgs),
    /// 创建一次性邀请，将邀请码写入新文件
    Invite {
        login: String,
        #[arg(long, short = 'o')]
        output: PathBuf,
    },
    /// 通过标准输入读取邀请码
    AcceptInvite(SignupArgs),
    /// 查看或更新本人的登录和 Git 提交匹配邮箱
    Email {
        /// 更换账号邮箱，保留原有通知邮箱
        #[arg(long, value_name = "EMAIL")]
        set: Option<String>,
    },
    /// 检查当前凭证与账号
    Status,
    /// 清除本地登录文件，保留服务端令牌
    Logout,
}

#[derive(Args)]
pub(super) struct SignupArgs {
    login: String,
    /// 账号邮箱，用于密码登录和 Git 提交匹配
    #[arg(long)]
    email: String,
}

fn stdin_secret() -> Result<String> {
    ensure!(!io::stdin().is_terminal(), "请通过管道或文件重定向提供密钥");
    let mut s = String::new();
    io::stdin().take(8193).read_to_string(&mut s)?;
    ensure!(s.len() <= 8192 && !s.trim().is_empty(), "密钥为空或超长");
    Ok(s.trim().to_string())
}

fn from_env(options: &Options, host: String) -> Result<Server> {
    let ca = options
        .ca
        .clone()
        .or_else(|| env::var_os("OPENGIT_CA").map(PathBuf::from))
        .map(fs::canonicalize)
        .transpose()?;
    Ok(Server {
        host,
        ca,
        plaintext: options.plaintext || env::var("OPENGIT_PLAINTEXT").as_deref() == Ok("1"),
    })
}

async fn client(options: Options, session: Session) -> Result<Client> {
    let channel = session.server.connect().await?;
    let api = OpenGitClient::new(channel.clone());
    Ok(Client {
        api,
        channel,
        options,
        session,
    })
}

fn host(options: &Options) -> Option<String> {
    options
        .host
        .clone()
        .or_else(|| env::var("OPENGIT_HOST").ok())
}

fn bound_secret(name: &str, host: &str) -> Result<String> {
    ensure!(
        env::var("OPENGIT_HOST").as_deref() == Ok(host),
        "使用 {name} 时必须设置匹配的 OPENGIT_HOST"
    );
    env::var(name).with_context(|| format!("请设置 {name} 或通过标准输入提供密钥"))
}

pub(super) async fn connect(options: Options, anonymous: bool) -> Result<Client> {
    let target = host(&options);
    let session = if !anonymous && env::var_os("OPENGIT_TOKEN").is_some() {
        let host = target.context("请设置 OPENGIT_HOST")?;
        Session {
            token: bound_secret("OPENGIT_TOKEN", &host)?,
            server: from_env(&options, host)?,
        }
    } else if let Some(session) =
        Session::load()?.filter(|s| target.as_ref().is_none_or(|t| *t == s.server.host))
    {
        ensure!(
            !options.plaintext || session.server.plaintext,
            "无法将已保存的 TLS 会话降级为明文"
        );
        if let Some(ca) = &options.ca {
            ensure!(
                session.server.ca.as_ref() == Some(&ca.canonicalize()?),
                "CA 已变更，请重新登录"
            );
        }
        session
    } else {
        ensure!(
            anonymous,
            "请先执行 og auth login，或设置 OPENGIT_HOST 和 OPENGIT_TOKEN"
        );
        Session {
            server: from_env(&options, target.unwrap_or_else(|| "127.0.0.1:50051".into()))?,
            token: String::new(),
        }
    };
    client(options, session).await
}

pub(super) async fn run(options: Options, action: Action) -> Result<()> {
    if let Action::Email { set } = action {
        let mut cx = connect(options, false).await?;
        let account = match set {
            Some(email) => rpc!(
                cx,
                update_account_email,
                AccountEmail {
                    email,
                    ..Default::default()
                }
            ),
            None => rpc!(cx, get_account_email, Empty {}),
        };
        let hint = if account.placeholder {
            "（占位邮箱，可用 og auth email --set EMAIL 更换）"
        } else {
            ""
        };
        return cx.show(&account, format_args!("{}{hint}", account.email));
    }
    if let Action::Token(command) = action {
        let mut cx = connect(options, false).await?;
        return super::admin::token(&mut cx, command).await;
    }
    if let Action::Invite { login, output } = action {
        ensure!(!output.try_exists()?, "目标文件已存在");
        let parent = output
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(std::path::Path::new("."));
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        let mut cx = connect(options, false).await?;
        let invitation = rpc!(cx, invite, Login { login });
        writeln!(file, "{}", invitation.token)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&output)?;
        return cx.show(
            &json!({"login":invitation.id,"expires":invitation.expires,"output":output}),
            format!("已将 {} 的邀请码写入 {}", invitation.id, output.display()),
        );
    }
    if matches!(action, Action::Logout) {
        let current = Session::load()?.context("没有本地登录记录")?;
        ensure!(
            host(&options).is_none_or(|h| h == current.server.host),
            "当前登录记录属于其他主机"
        );
        fs::remove_file(session_path()?)?;
        return options.print(
            &json!({"host":current.server.host,"logged_in":false}),
            "已清除本地登录记录",
        );
    }
    let login = !matches!(action, Action::Status);
    let pending = login.then(Session::prepare_login).transpose()?;
    let mut cx = if login {
        let host = host(&options).unwrap_or_else(|| "127.0.0.1:50051".into());
        let server = from_env(&options, host)?;
        let mut cx = client(
            options,
            Session {
                server,
                token: String::new(),
            },
        )
        .await?;
        cx.session.token = match action {
            Action::Login { with_token } => {
                if with_token || env::var_os("OPENGIT_TOKEN").is_none() {
                    stdin_secret()?
                } else {
                    bound_secret("OPENGIT_TOKEN", &cx.session.server.host)?
                }
            }
            Action::Activate(SignupArgs { login, email }) => {
                let secret = if env::var_os("OPENGIT_BOOTSTRAP").is_some() {
                    bound_secret("OPENGIT_BOOTSTRAP", &cx.session.server.host)?
                } else {
                    stdin_secret()?
                };
                cx.api
                    .activate(Signup {
                        login,
                        secret,
                        email,
                    })
                    .await?
                    .into_inner()
                    .token
            }
            Action::AcceptInvite(SignupArgs { login, email }) => {
                cx.api
                    .accept_invite(Signup {
                        login,
                        secret: stdin_secret()?,
                        email,
                    })
                    .await?
                    .into_inner()
                    .token
            }
            _ => unreachable!(),
        };
        cx
    } else {
        connect(options, false).await?
    };
    let user = rpc!(cx, profile, User::default());
    if let Some(tmp) = pending {
        cx.session.save(tmp)?;
    }
    let server = &cx.session.server;
    cx.show(&json!({"login":user.login,"admin":user.admin,"host":server.host,"plaintext":server.plaintext}),format!("{} · {} · {}",user.login,server.host,if server.plaintext{"回环明文"}else{"TLS"}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_signup_commands_require_email() {
        for action in ["activate", "accept-invite"] {
            let args = ["og", "auth", action, "alice"];
            let error = Cli::try_parse_from(args).err().unwrap();
            assert_eq!(
                error.kind(),
                clap::error::ErrorKind::MissingRequiredArgument
            );
            assert!(error.to_string().contains("--email"));
            assert!(
                Cli::try_parse_from(args.into_iter().chain(["--email", "alice@example.com"]))
                    .is_ok()
            );
        }
    }
}
