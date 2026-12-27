// [INPUT]: 组织名称、账号、公钥文件和通知游标
// [OUTPUT]: 组织成员变更、公钥登记、过期管理和收件箱
// [POS]: 沿用服务端角色约束，只发送公钥
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

#[derive(Subcommand)]
pub(super) enum Organization {
    /// 创建组织
    Create {
        name: String,
        #[arg(short, long, default_value = "")]
        description: String,
    },
    /// 修改组织名称并保留旧 Git 地址
    Rename { org: String, name: String },
    /// 删除没有仓库和待转移仓库的组织
    Delete {
        org: String,
        #[arg(long)]
        yes: bool,
    },
    /// 列出所属组织
    List,
    /// 查看成员和团队
    Members { org: String },
    /// 添加成员或调整角色
    AddMember {
        org: String,
        login: String,
        #[arg(long,default_value="member",value_parser=["member","owner"])]
        role: String,
        #[arg(long, default_value = "")]
        team: String,
    },
    /// 移除组织或团队成员
    RemoveMember {
        org: String,
        login: String,
        #[arg(long, default_value = "")]
        team: String,
    },
}

pub(super) async fn org(cx: &mut Client, cmd: Organization) -> Result<()> {
    let member = match cmd {
        Organization::Create { name, description } => {
            let org = rpc!(
                cx,
                create_organization,
                Org {
                    name,
                    description,
                    ..Default::default()
                }
            );
            return cx.show(&org, &org.name);
        }
        Organization::Rename { org, name } => {
            let value = rpc!(cx, rename_organization, OrgRename { org, name });
            return cx.show(&value, &value.name);
        }
        Organization::Delete { org, yes } => {
            ensure!(yes, "删除组织需要 --yes");
            rpc!(
                cx,
                delete_organization,
                Org {
                    name: org,
                    ..Default::default()
                }
            );
            return cx.show(&(), "组织已删除");
        }
        Organization::List => {
            let data = rpc!(cx, list_organizations, Empty {});
            return cx.list(&data.organizations, "组织\t描述", |o| {
                format!("{}\t{}", o.name, o.description)
            });
        }
        Organization::Members { org } => {
            let data = rpc!(
                cx,
                list_members,
                Org {
                    name: org,
                    ..Default::default()
                }
            );
            return cx.list(&data.members, "账号\t角色\t团队", |m| {
                format!("{}\t{}\t{}", m.login, m.role, m.team)
            });
        }
        Organization::AddMember {
            org,
            login,
            role,
            team,
        } => {
            ensure!(
                team.is_empty() || role == "member",
                "团队仅支持 member 角色"
            );
            Member {
                org,
                login,
                role,
                team,
            }
        }
        Organization::RemoveMember { org, login, team } => Member {
            org,
            login,
            team,
            role: "remove".into(),
        },
    };
    if member.team.is_empty() {
        rpc!(cx, set_member, member.clone());
    } else {
        rpc!(cx, set_team_member, member.clone());
    }
    cx.show(
        &member,
        format!("{} · {} · {}", member.org, member.login, member.role),
    )
}

#[derive(Subcommand)]
pub(super) enum Ssh {
    /// 查看公钥到期和最近使用时间
    Usage,
    /// 更新公钥到期时间，传 Unix 秒数，0 表示长期有效
    Expire { id: String, expires: i64 },
    /// 添加 Ed25519 公钥
    Add {
        file: PathBuf,
        #[arg(short = 't', long)]
        title: Option<String>,
    },
    /// 查看登记记录
    List,
    /// 按登记 ID 撤销公钥，须加 --yes
    Delete {
        id: String,
        #[arg(long)]
        yes: bool,
    },
}

pub(super) async fn ssh(cx: &mut Client, cmd: Ssh) -> Result<()> {
    match cmd {
        Ssh::Usage => {
            let results = rpc!(cx, list_key_usage, Empty {});
            super::admin::keys(cx, &results.keys)
        }
        Ssh::Expire { id, expires } => {
            let key = rpc!(
                cx,
                set_ssh_key_expiry,
                DeployKey {
                    id,
                    expires,
                    ..Default::default()
                }
            );
            super::admin::keys(cx, &[key])
        }
        Ssh::Add { file, title } => {
            let public_key = std::fs::read_to_string(&file)?;
            ensure!(
                public_key.lines().count() == 1 && public_key.starts_with("ssh-ed25519 "),
                "请指定单行 Ed25519 公钥文件"
            );
            let title = title.unwrap_or_else(|| {
                file.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into()
            });
            let key = rpc!(cx, add_ssh_key, NewSshKey { title, public_key });
            cx.show(&key, format!("{} · {}", key.id, key.fingerprint))
        }
        Ssh::List => {
            let data = rpc!(cx, list_ssh_keys, Empty {});
            cx.list(&data.keys, "ID\t标题\t指纹", |k| {
                format!("{}\t{}\t{}", k.id, k.title, k.fingerprint)
            })
        }
        Ssh::Delete { id, yes } => {
            ensure!(yes, "撤销公钥需要 --yes");
            rpc!(cx, delete_ssh_key, Key { id: id.clone() });
            cx.show(&json!({"deleted":id}), format!("已撤销 {id}"))
        }
    }
}

#[derive(Subcommand)]
pub(super) enum InboxAction {
    /// 列出通知
    List {
        #[arg(long)]
        unread: bool,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long,short='L',default_value_t=30,value_parser=clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 按事件 ID 标为已读
    Read { id: i64 },
}

pub(super) async fn inbox(cx: &mut Client, cmd: InboxAction) -> Result<()> {
    match cmd {
        InboxAction::List {
            unread,
            after,
            limit,
        } => {
            let data = rpc!(
                cx,
                list_notifications,
                Inbox {
                    unread,
                    after,
                    limit,
                    id: 0
                }
            );
            cx.list(
                &data.notifications,
                "ID\t已读\t操作者\t事件\t仓库",
                |n| {
                    n.event
                        .as_ref()
                        .map(|e| {
                            format!(
                                "{}\t{}\t{}\t{}\t{}",
                                e.id, n.read, e.actor, e.action, e.repo
                            )
                        })
                        .unwrap_or_default()
                },
            )
        }
        InboxAction::Read { id } => {
            ensure!(id > 0, "事件 ID 必须大于 0");
            rpc!(
                cx,
                mark_read,
                Inbox {
                    id,
                    ..Default::default()
                }
            );
            cx.show(&json!({"read":id}), format!("已读 {id}"))
        }
    }
}
