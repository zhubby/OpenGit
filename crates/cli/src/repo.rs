// [INPUT]: 明确的仓库名或本地 Git origin、已登录主机
// [OUTPUT]: 仓库信息、授权、转移、批量导入导出、镜像预演、派生与原生或 gRPC 克隆
// [POS]: 从会话构造可信地址，仅同主机 opengit:// 传输继承环境令牌
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_remote::client::git_command;

#[derive(Subcommand)]
pub(super) enum Action {
    /// 更改仓库名
    Rename { name: String },
    /// 向新所有者发起转移，接收方加 --accept
    Transfer {
        owner: String,
        #[arg(long)]
        accept: bool,
        #[arg(long)]
        yes: bool,
    },
    /// 从当前仓库派生新仓库
    Fork {
        name: String,
        #[arg(long)]
        template: bool,
    },
    /// 同步派生仓库
    Sync,
    /// 从 Git URL 或本地仓库导入
    Import(mirror::Import),
    /// 读取 JSON 清单，批量导入 Git 仓库
    ImportBatch { manifest: PathBuf },
    /// 从离线文件分批导入协作历史，重复运行自动续传
    ImportHistory(history::Import),
    /// 分页查看外部记录和本地编号映射
    ImportStatus(history::Status),
    /// 导出 Git 裸仓库或协作元数据
    Export {
        output: PathBuf,
        #[arg(long)]
        metadata: bool,
    },
    /// 按 JSON 仓库列表导出多个裸仓库，可同时保存协作元数据
    ExportBatch {
        manifest: PathBuf,
        output: PathBuf,
        #[arg(long)]
        metadata: bool,
    },
    /// 预演、执行一次或周期性同步分支、标签和 notes
    Mirror(mirror::Mirror),
    /// 创建仓库。NAME 可使用 owner/name，默认私有
    Create {
        name: String,
        #[arg(short = 'd', long, default_value = "")]
        description: String,
        #[arg(long, default_value = "main")]
        default_branch: String,
        #[arg(long, visible_alias = "readme")]
        add_readme: bool,
        #[arg(long, conflicts_with = "private")]
        internal: bool,
        #[arg(long)]
        private: bool,
        #[arg(long)]
        clone: bool,
    },
    /// 列出可见仓库
    List {
        #[arg(long, short = 'q', default_value = "")]
        query: String,
        #[arg(long,short='L',default_value_t=30,value_parser=clap::value_parser!(i64).range(1..=200))]
        limit: i64,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long)]
        deleted: bool,
    },
    /// 查看详情
    View { name: Option<String> },
    /// 使用本地 Git 克隆，同主机可选 gRPC、HTTPS 或 SSH
    Clone {
        name: String,
        directory: Option<PathBuf>,
        #[arg(long,default_value="grpc",value_parser=["grpc","ssh","https"])]
        protocol: String,
        #[arg(long,value_parser=clap::value_parser!(u16).range(1..))]
        port: Option<u16>,
    },
    /// 修改仓库描述或默认分支
    Edit {
        name: Option<String>,
        #[arg(long, short = 'd')]
        description: Option<String>,
        #[arg(long)]
        default_branch: Option<String>,
    },
    /// 查看显式仓库授权
    Collaborators,
    /// 设置用户或团队权限
    Grant {
        subject: String,
        #[arg(long,value_parser=["read","triage","write","maintain","admin"])]
        role: String,
        #[arg(long)]
        team: bool,
    },
    /// 撤销用户或团队权限
    Revoke {
        subject: String,
        #[arg(long)]
        team: bool,
        #[arg(long)]
        yes: bool,
    },
    /// 归档为只读仓库
    Archive { name: Option<String> },
    /// 解除归档
    Unarchive { name: Option<String> },
    /// 软删除指定仓库，须加 --yes
    Delete {
        name: String,
        #[arg(long)]
        yes: bool,
    },
    /// 恢复软删除的仓库
    Restore { name: String },
}

fn origin(url: &str, host: &str) -> Result<String> {
    let (protocol, rest) = url.split_once("://").unwrap_or(("scp", url));
    let (authority, path) = if protocol == "scp" {
        rest.strip_prefix("git@")
            .and_then(|r| r.split_once(':'))
            .context("无法识别 origin，请用 -R owner/repo")?
    } else {
        rest.split_once('/').context("origin 缺少仓库路径")?
    };
    let address = authority.rsplit('@').next().unwrap();
    let path = match protocol {
        "opengit" => {
            ensure!(address == host, "origin 主机不匹配，请用 -R owner/repo");
            path
        }
        "https" | "http" | "ssh" | "scp" => {
            let local = host.parse::<http::uri::Authority>()?;
            let remote = address.parse::<http::uri::Authority>()?;
            ensure!(
                local.host().eq_ignore_ascii_case(remote.host()),
                "origin 主机不匹配，请用 -R owner/repo"
            );
            path.strip_suffix(".git").unwrap_or(path)
        }
        _ => bail!("无法识别 origin，请用 -R owner/repo"),
    };
    ensure!(
        path.split('/').count() == 2
            && path.split('/').all(|s| !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))),
        "仓库路径无效，请用 -R owner/repo"
    );
    Ok(path.into())
}

pub(super) fn git_value(args: &[&str]) -> Result<String> {
    let out = git_command()
        .args(args)
        .output()
        .context("请安装 Git 或显式指定参数")?;
    ensure!(
        out.status.success(),
        "无法读取本地 Git 仓库，请显式指定参数"
    );
    Ok(String::from_utf8(out.stdout)?.trim().into())
}

impl Client {
    pub(super) fn repo(&self, name: Option<String>) -> Result<String> {
        if let Some(name) = name.or_else(|| self.options.repo.clone()) {
            return Ok(name);
        }
        origin(
            &git_value(&["remote", "get-url", "origin"])
                .context("请使用 -R owner/repo 指定仓库")?,
            &self.session.server.host,
        )
    }

    pub(super) async fn repository(&mut self, repo: String) -> Result<Repository> {
        Ok(rpc!(self, get_repository, Repo { repo }))
    }
}
pub(super) fn adapter(cx: &Client) -> Result<std::process::Command> {
    let mut cmd = git_command();
    // 文件登录交给适配器按主机读取。自动化克隆只转交当前端点的环境凭证。
    if std::env::var_os("OPENGIT_TOKEN").is_some() {
        let endpoint = &cx.session.server;
        cmd.env("OPENGIT_TOKEN", &cx.session.token)
            .env("OPENGIT_HOST", &endpoint.host);
        cmd.env(
            "OPENGIT_PLAINTEXT",
            if endpoint.plaintext { "1" } else { "0" },
        );
        if let Some(ca) = &endpoint.ca {
            cmd.env("OPENGIT_CA", ca);
        }
    }
    let exe = std::env::current_exe()?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    cmd.env(
        "PATH",
        std::env::join_paths(
            std::iter::once(exe.parent().unwrap().to_owned()).chain(std::env::split_paths(&path)),
        )?,
    );
    cmd.env("GIT_ALLOW_PROTOCOL", "opengit");
    Ok(cmd)
}

fn clone(
    cx: &Client,
    r: &Repository,
    directory: Option<PathBuf>,
    protocol: &str,
    port: Option<u16>,
) -> Result<()> {
    let host = &cx.session.server.host;
    let domain = host.parse::<http::uri::Authority>()?;
    let name = format!("{}/{}", r.owner, r.name);
    let (mut cmd, url) = match protocol {
        "grpc" => {
            ensure!(port.is_none(), "gRPC 使用登录主机端口");
            (adapter(cx)?, format!("opengit://{host}/{name}"))
        }
        "ssh" => (
            git_command(),
            format!(
                "ssh://git@{}:{}/{name}.git",
                domain.host(),
                port.unwrap_or(2222)
            ),
        ),
        "https" => {
            let mut cmd = git_command();
            if let Some(ca) = &cx.session.server.ca {
                cmd.env("GIT_SSL_CAINFO", ca);
            }
            (
                cmd,
                format!(
                    "https://{}:{}/{name}.git",
                    domain.host(),
                    port.unwrap_or(8443)
                ),
            )
        }
        _ => unreachable!(),
    };
    cmd.args(["clone", "--"]).arg(url);
    if let Some(dir) = directory {
        cmd.arg(dir);
    }
    ensure!(
        cmd.status().context("无法执行 git clone")?.success(),
        "克隆失败，请检查 Git 和对应协议的凭证"
    );
    Ok(())
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    let r = match action {
        Action::ImportHistory(spec) => return history::import(cx, spec).await,
        Action::ImportStatus(spec) => return history::status(cx, spec).await,
        Action::Import(spec) => return mirror::import(cx, spec).await,
        Action::ImportBatch { manifest } => return mirror::batch(cx, manifest).await,
        Action::Export { output, metadata } => return mirror::export(cx, output, metadata).await,
        Action::ExportBatch {
            manifest,
            output,
            metadata,
        } => {
            return mirror::export_batch(cx, manifest, output, metadata).await;
        }
        Action::Mirror(spec) => return mirror::run(cx, spec).await,
        Action::Transfer { owner, accept, yes } => {
            ensure!(yes, "转移仓库需要 --yes");
            let repo = cx.repo(None)?;
            rpc!(
                cx,
                transfer_repository,
                Transfer {
                    repo,
                    owner,
                    accept
                }
            )
        }
        Action::Fork { name, template } => {
            let repo = cx.repo(None)?;
            let (owner, name) = name.split_once('/').unwrap_or(("", &name));
            rpc!(
                cx,
                fork_repository,
                ForkSpec {
                    repo,
                    owner: owner.into(),
                    name: name.into(),
                    template
                }
            )
        }
        Action::Sync => {
            let repo = cx.repo(None)?;
            rpc!(cx, sync_fork, Repo { repo })
        }
        Action::Collaborators => {
            let repo = cx.repo(None)?;
            let rows = rpc!(cx, list_collaborators, Repo { repo });
            return cx.list(&rows.grants, "用户\t团队\t角色", |g| {
                format!("{}\t{}\t{}", g.login, g.team, g.role)
            });
        }
        Action::Grant {
            subject,
            role,
            team,
        } => {
            let value = match role.as_str() {
                "read" => 1,
                "triage" => 2,
                "write" => 3,
                "maintain" => 4,
                "admin" => 5,
                _ => unreachable!(),
            };
            return grant(cx, subject, team, value).await;
        }
        Action::Revoke { subject, team, yes } => {
            ensure!(yes, "撤销权限需要 --yes");
            return grant(cx, subject, team, 0).await;
        }
        Action::Create {
            name,
            description,
            default_branch,
            add_readme,
            internal,
            clone: checkout,
            ..
        } => {
            let (owner, name) = name.split_once('/').unwrap_or(("", &name));
            let r = rpc!(
                cx,
                create_repository,
                NewRepo {
                    owner: owner.into(),
                    name: name.into(),
                    description,
                    internal,
                    branch: default_branch,
                    readme: add_readme
                }
            );
            if checkout {
                clone(cx, &r, None, "grpc", None)
                    .context("远端仓库已创建，可用 og repo clone 重试")?;
            }
            r
        }
        Action::Clone {
            name,
            directory,
            protocol,
            port,
        } => {
            let r = cx.repository(name).await?;
            clone(cx, &r, directory, &protocol, port)?;
            r
        }
        Action::List {
            query,
            limit,
            after,
            deleted,
        } => {
            let rows = rpc!(
                cx,
                list_repositories,
                Page {
                    query,
                    limit,
                    after,
                    deleted
                }
            );
            return cx.list(&rows.repositories, "仓库\t默认分支\t描述", |r| {
                format!("{}/{}\t{}\t{}", r.owner, r.name, r.branch, r.description)
            });
        }
        Action::View { name } => cx.repository(cx.repo(name)?).await?,
        Action::Delete { name, yes } => {
            ensure!(yes, "删除仓库需要 --yes");
            rpc!(cx, delete_repository, Repo { repo: name.clone() });
            return cx.show(&json!({"deleted":name}), format!("已删除 {name}"));
        }
        Action::Restore { name } => rpc!(cx, restore_repository, Repo { repo: name }),
        edit => {
            let (name, patch) = match edit {
                Action::Rename { name } => (
                    None,
                    RepoPatch {
                        name: Some(name),
                        ..Default::default()
                    },
                ),
                Action::Edit {
                    name,
                    description,
                    default_branch,
                } => {
                    ensure!(
                        description.is_some() || default_branch.is_some(),
                        "请提供要修改的字段"
                    );
                    (
                        name,
                        RepoPatch {
                            description,
                            branch: default_branch,
                            ..Default::default()
                        },
                    )
                }
                Action::Archive { name } => (
                    name,
                    RepoPatch {
                        archived: Some(true),
                        ..Default::default()
                    },
                ),
                Action::Unarchive { name } => (
                    name,
                    RepoPatch {
                        archived: Some(false),
                        ..Default::default()
                    },
                ),
                _ => unreachable!(),
            };
            let r = cx.repository(cx.repo(name)?).await?;
            rpc!(
                cx,
                update_repository,
                RepoPatch {
                    repo: r.id,
                    version: r.version,
                    ..patch
                }
            )
        }
    };
    cx.show(
        &r,
        format!(
            "{}/{} · {} · {}{}\n{}",
            r.owner,
            r.name,
            if r.internal { "内部" } else { "私有" },
            r.branch,
            if r.archived { " · 已归档" } else { "" },
            r.description
        ),
    )
}

async fn grant(cx: &mut Client, subject: String, team: bool, role: i64) -> Result<()> {
    let mut entry = Grant {
        repo: cx.repo(None)?,
        role,
        ..Default::default()
    };
    if team {
        entry.team = subject.clone();
    } else {
        entry.login = subject.clone();
    }
    rpc!(cx, set_collaborator, entry.clone());
    cx.show(
        &entry,
        format!("{} · {} · 角色 {}", entry.repo, subject, role),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn infer_repository_only_on_selected_host() {
        for url in [
            "opengit://local:50051/dev/demo",
            "https://alice@local:8443/dev/demo.git",
            "git@local:dev/demo.git",
            "ssh://git@local:2222/dev/demo.git",
        ] {
            assert_eq!(origin(url, "local:50051").unwrap(), "dev/demo");
        }
        for url in [
            "opengit://local:3333/dev/demo",
            "other://local:50051/dev/demo",
            "git@other:dev/demo.git",
            "/tmp/demo",
            "https://local/a/b/c",
        ] {
            assert!(origin(url, "local:50051").is_err());
        }
    }
}
