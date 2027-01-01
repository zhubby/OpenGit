// [INPUT]: 当前会话、账号、仓库、令牌范围和 OpenSSH 公钥
// [OUTPUT]: 在线备份、实例监控、指标导出与维护、统计、审计、账号与仓库管理、私有令牌文件、可选永久站点凭据、站点集成和部署密钥轮换
// [POS]: 令牌仅落入新文件，服务令牌持久化后才激活并迁移 CI 规则
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use std::path::Path;

#[derive(Subcommand)]
pub(super) enum Action {
    /// 查看当前数据库、格式版本和实例统计
    Stats,
    /// 在服务端配置的外置目录创建全量快照，名称不可重复
    Backup { name: String },
    /// 查看请求、传输、磁盘和上次维护结果
    Monitor,
    /// 将实例指标写到 Prometheus 文本或发送至 OTLP/HTTP 接收器
    Metrics(metrics::Export),
    /// 巡检全部仓库，加 -R 指定单仓，加 --gc --yes 回收对象
    Maintenance {
        #[arg(long)]
        gc: bool,
        #[arg(long, requires = "gc")]
        yes: bool,
    },
    /// 列出账号
    Users {
        #[arg(long, default_value = "")]
        query: String,
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long,default_value_t=30,value_parser=clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 读取审计日志，加 -R 限定仓库
    Audit {
        #[arg(long, default_value_t = 0)]
        after: i64,
        #[arg(long,default_value_t=30,value_parser=clap::value_parser!(i64).range(1..=200))]
        limit: i64,
    },
    /// 禁用账号并撤销其登录凭证
    Disable {
        login: String,
        #[arg(long)]
        yes: bool,
    },
    /// 重新启用账号
    Enable { login: String },
    /// 设置仓库容量上限，单位为字节
    Quota { bytes: i64 },
    /// 校验仓库
    Verify,
}

pub(super) async fn run(cx: &mut Client, action: Action) -> Result<()> {
    match action {
        Action::Metrics(args) => metrics::run(cx, args).await,
        Action::Monitor => {
            let s = rpc!(cx, get_monitoring, Empty {});
            cx.show(&s, serde_json::to_string_pretty(&s)?)
        }
        Action::Maintenance { gc, yes } => {
            ensure!(!gc || yes, "回收不可达对象需要 --yes");
            let repo = cx.options.repo.clone().unwrap_or_default();
            let report = rpc!(cx, run_maintenance, MaintenanceRequest { repo, gc });
            cx.show(&report, serde_json::to_string_pretty(&report)?)?;
            ensure!(
                report.failed == 0 && report.skipped == 0,
                "存在失败或跳过的仓库，请查看维护报告"
            );
            Ok(())
        }
        Action::Backup { name } => {
            let result = rpc!(cx, create_backup, BackupRequest { name });
            cx.show(
                &result,
                format!(
                    "{}  manifest.json SHA-256 {}",
                    result.name, result.manifest_sha256
                ),
            )
        }
        Action::Stats => {
            let s = rpc!(cx, stats, Empty {});
            cx.show(&s, serde_json::to_string_pretty(&s)?)
        }
        Action::Users {
            query,
            after,
            limit,
        } => {
            let data = rpc!(
                cx,
                list_users,
                Page {
                    query,
                    after,
                    limit,
                    deleted: false
                }
            );
            cx.list(&data.users, "用户\t显示名\t管理员\t禁用", |u| {
                format!("{}\t{}\t{}\t{}", u.login, u.display, u.admin, u.disabled)
            })
        }
        Action::Audit { after, limit } => {
            let repo = match cx.options.repo.clone() {
                Some(r) => cx.repository(r).await?.id,
                None => String::new(),
            };
            let data = rpc!(
                cx,
                audit,
                EventQuery {
                    repo,
                    after,
                    limit,
                    ..Default::default()
                }
            );
            cx.list(
                &data.events,
                "ID\t时间\t用户\t仓库\t事件\t详情",
                |e| {
                    format!(
                        "{}\t{}\t{}\t{}\t{}\t{}",
                        e.id, e.created, e.actor, e.repo, e.action, e.detail
                    )
                },
            )
        }
        Action::Disable { yes: false, .. } => bail!("禁用账号需要 --yes"),
        Action::Disable { ref login, .. } | Action::Enable { ref login } => {
            let disabled = matches!(action, Action::Disable { .. });
            rpc!(
                cx,
                set_disabled,
                User {
                    login: login.clone(),
                    disabled,
                    ..Default::default()
                }
            );
            cx.show(
                &json!({"login":login,"disabled":disabled}),
                format!("{login} · disabled={disabled}"),
            )
        }
        Action::Quota { bytes } => {
            let r = cx.repository(cx.repo(None)?).await?;
            let updated = rpc!(
                cx,
                update_repository,
                RepoPatch {
                    repo: r.id,
                    version: r.version,
                    quota: Some(bytes),
                    ..Default::default()
                }
            );
            cx.show(&updated, format!("{} 字节", updated.quota))
        }
        Action::Verify => {
            let repo = cx.repo(None)?;
            rpc!(cx, verify_repository, Repo { repo: repo.clone() });
            cx.show(
                &json!({"repo":repo,"verified":true}),
                format!("{repo} 校验通过"),
            )
        }
    }
}

#[derive(Subcommand)]
pub(super) enum Token {
    /// 查看令牌范围和最近使用时间
    List,
    /// 创建新令牌。站点集成使用稳定名称和 --service --scope code:read,site:manage，省略 -R
    Create {
        name: String,
        #[arg(long, short = 'o')]
        output: PathBuf,
        #[arg(long,default_value_t=1,value_parser=clap::value_parser!(i64).range(1..=5))]
        role: i64,
        #[arg(long,default_value_t=7776000,value_parser=clap::value_parser!(i64).range(1..=31536000))]
        ttl: i64,
        /// 仅实例管理员可为站点管理凭据指定永久有效
        #[arg(long, conflicts_with = "ttl")]
        permanent: bool,
        #[arg(long)]
        service: bool,
        #[arg(long = "scope", value_delimiter = ',')]
        scopes: Vec<String>,
    },
    /// 按原授权轮换。站点令牌保留映射，仓库服务令牌同时迁移必需检查，CI 须重跑
    Rotate {
        id: String,
        #[arg(long, short = 'o')]
        output: PathBuf,
        #[arg(long,default_value_t=7776000,value_parser=clap::value_parser!(i64).range(1..=31536000))]
        ttl: i64,
        /// 仅实例管理员可为站点管理凭据指定永久有效
        #[arg(long, conflicts_with = "ttl")]
        permanent: bool,
        #[arg(long)]
        yes: bool,
    },
    /// 按 ID 撤销令牌
    Revoke {
        id: String,
        #[arg(long)]
        yes: bool,
    },
}

pub(super) async fn token(cx: &mut Client, action: Token) -> Result<()> {
    let (spec, output, previous) = match action {
        Token::List => {
            let data = rpc!(cx, list_tokens, Empty {});
            return cx.list(
                &data.tokens,
                "ID\t名称\t仓库\t角色\t服务\t到期\t最近使用",
                |t| {
                    format!(
                        "{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        t.id,
                        t.name,
                        t.repo,
                        t.role,
                        t.service,
                        if t.expires == 0
                            && t.service
                            && t.scopes.iter().any(|s| s == "site:manage")
                        {
                            "永久".to_owned()
                        } else {
                            t.expires.to_string()
                        },
                        t.last_used
                    )
                },
            );
        }
        Token::Revoke { id, yes } => {
            ensure!(yes, "撤销令牌需要 --yes");
            rpc!(cx, revoke_token, Key { id: id.clone() });
            return cx.show(&json!({"revoked":id}), format!("已撤销 {id}"));
        }
        Token::Create {
            name,
            output,
            role,
            ttl,
            permanent,
            service,
            scopes,
        } => {
            let repo = cx.options.repo.clone().unwrap_or_default();
            (
                TokenSpec {
                    name,
                    repo,
                    role,
                    ttl: if permanent { -1 } else { ttl },
                    service,
                    scopes,
                },
                output,
                None,
            )
        }
        Token::Rotate {
            id,
            output,
            ttl,
            permanent,
            yes,
        } => {
            ensure!(yes, "轮换令牌需要 --yes");
            let old = rpc!(cx, list_tokens, Empty {})
                .tokens
                .into_iter()
                .find(|t| t.id == id)
                .context("找不到待轮换令牌")?;
            (
                TokenSpec {
                    name: old.name,
                    repo: old.repo,
                    role: old.role,
                    ttl: if permanent { -1 } else { ttl },
                    service: old.service,
                    scopes: old.scopes,
                },
                output,
                Some(id),
            )
        }
    };
    ensure!(!output.try_exists()?, "目标文件已存在");
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    let permanent = spec.ttl == -1;
    let credential = if let Some(id) = previous.as_ref().filter(|_| spec.service) {
        let prepared = rpc!(
            cx,
            prepare_service_token_rotation,
            ServiceTokenRequest {
                id: id.clone(),
                ttl: spec.ttl
            }
        );
        ensure!(prepared.rotation.is_some(), "服务端未返回轮换凭据");
        prepared
    } else {
        rpc!(cx, mint_token, spec)
    };
    let save = || -> Result<()> {
        ensure!(
            permanent == (credential.expires == 0),
            "服务端返回的令牌有效期与请求不符"
        );
        writeln!(file, "{}", credential.token)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&output)?;
        #[cfg(unix)]
        std::fs::File::open(parent)?.sync_all()?;
        Ok(())
    };
    if let Err(error) = save() {
        if credential.rotation.is_some() {
            return Err(error.context("未激活新服务令牌，旧令牌和规则未变"));
        }
        let request = cx.request(Key {
            id: credential.id.clone(),
        })?;
        if cx.api.revoke_token(request).await.is_err() {
            bail!("写入失败，请手动撤销令牌 {} · {error}", credential.id);
        }
        return Err(error);
    }
    if let Some(rotation) = credential.rotation {
        let old = rotation.previous_id.clone();
        let request = cx.request(rotation)?;
        if let Err(status) = cx.api.rotate_service_token(request).await {
            return Err(tonic::Status::new(
                status.code(),
                format!(
                    "新凭据已写入 {}，轮换未确认。请用 og auth token list 核对新 ID {} 和旧 ID {old}，请勿直接撤销旧令牌。{}",
                    output.display(), credential.id, status.message(),
                ),
            )
            .into());
        }
    } else if let Some(id) = previous {
        let request = cx.request(Key { id: id.clone() })?;
        if cx.api.revoke_token(request).await.is_err() {
            bail!(
                "新令牌 {} 已写入 {}，请检查并手动撤销旧令牌 {id}",
                credential.id,
                output.display()
            );
        }
    }
    cx.show(
        &json!({"id":credential.id,"expires":credential.expires,"output":output}),
        format!("已将令牌 {} 写入 {}", credential.id, output.display()),
    )
}

#[derive(Subcommand)]
pub(super) enum Deploy {
    /// 查看仓库部署公钥及最近使用时间
    List,
    /// 添加 Ed25519 公钥，默认只读，expires 为 Unix 秒数
    Add {
        file: PathBuf,
        #[arg(long, short = 't')]
        title: String,
        #[arg(long)]
        writable: bool,
        #[arg(long, default_value_t = 0)]
        expires: i64,
    },
    /// 原子替换部署公钥，保留标题、期限和原权限
    Rotate {
        id: String,
        file: PathBuf,
        #[arg(long)]
        yes: bool,
    },
    /// 撤销仓库部署公钥
    Delete {
        id: String,
        #[arg(long)]
        yes: bool,
    },
}

pub(super) fn keys(cx: &Client, rows: &[DeployKey]) -> Result<()> {
    cx.list(
        rows,
        "ID\t标题\t可写\t到期\t最近使用\t指纹",
        |k| {
            format!(
                "{}\t{}\t{}\t{}\t{}\t{}",
                k.id, k.title, k.writable, k.expires, k.last_used, k.fingerprint
            )
        },
    )
}

pub(super) async fn deploy(cx: &mut Client, action: Deploy) -> Result<()> {
    let repo = cx.repo(None)?;
    match action {
        Deploy::List => {
            let data = rpc!(cx, list_deploy_keys, Repo { repo });
            keys(cx, &data.keys)
        }
        Deploy::Add {
            file,
            title,
            writable,
            expires,
        } => {
            let public_key = std::fs::read_to_string(file)?;
            ensure!(
                public_key.lines().count() == 1 && public_key.starts_with("ssh-ed25519 "),
                "请指定单行 Ed25519 公钥文件"
            );
            let key = rpc!(
                cx,
                add_deploy_key,
                DeployKey {
                    repo,
                    public_key,
                    title,
                    writable,
                    expires,
                    ..Default::default()
                }
            );
            cx.show(&key, format!("{} · {}", key.id, key.fingerprint))
        }
        Deploy::Rotate { id, file, yes } => {
            ensure!(yes, "轮换部署公钥需要 --yes");
            let public_key = std::fs::read_to_string(file)?;
            ensure!(
                public_key.lines().count() == 1 && public_key.starts_with("ssh-ed25519 "),
                "请指定单行 Ed25519 公钥文件"
            );
            let key = rpc!(
                cx,
                rotate_deploy_key,
                DeployKey {
                    repo,
                    id,
                    public_key,
                    ..Default::default()
                }
            );
            cx.show(&key, format!("{} · {}", key.id, key.fingerprint))
        }
        Deploy::Delete { id, yes } => {
            ensure!(yes, "撤销部署公钥需要 --yes");
            rpc!(
                cx,
                delete_deploy_key,
                DeployKey {
                    repo,
                    id: id.clone(),
                    ..Default::default()
                }
            );
            cx.show(&json!({"deleted":id}), format!("已撤销 {id}"))
        }
    }
}
