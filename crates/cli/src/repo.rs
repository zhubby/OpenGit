// [INPUT]: 明确的仓库名或本地 Git origin、已登录主机
// [OUTPUT]: 仓库信息、协作者授权、版本化修改与克隆结果
// [POS]: 远端只提供仓库路径，仅克隆时传递同主机的环境令牌
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_remote::client::git_command;

#[derive(Subcommand)]
pub(super) enum Action {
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
    /// 使用本地 Git 和 opengit:// 克隆
    Clone {
        name: String,
        directory: Option<PathBuf>,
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
fn clone(cx: &Client, r: &Repository, directory: Option<PathBuf>) -> Result<()> {
    let mut cmd = git_command();
    cmd.args(["clone", "--"]).arg(format!(
        "opengit://{}/{}/{}",
        cx.session.server.host, r.owner, r.name
    ));
    if let Some(dir) = directory {
        cmd.arg(dir);
    }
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
    ensure!(
        cmd.status().context("无法执行 git clone")?.success(),
        "克隆失败，请检查 Git 和 git-remote-opengit"
    );
    Ok(())
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    let r = match action {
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
                clone(cx, &r, None).context("远端仓库已创建，可用 og repo clone 重试")?;
            }
            r
        }
        Action::Clone { name, directory } => {
            let r = cx.repository(name).await?;
            clone(cx, &r, directory)?;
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
