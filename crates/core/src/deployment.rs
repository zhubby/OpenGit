// [INPUT]: 完整实例管理员、部署环境、监听快照、带版本的网络或 Webhook 策略
// [OUTPUT]: 脱敏部署状态、可恢复的启动覆盖和当前生效的 Webhook 额外源
// [POS]: 按组更新 settings，在同一事务中复核版本并审计，整库恢复清除原机配置
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{config, deployment_network, store::*, webhook_target};
use deployment_patch::Change;

const KEY: &str = "deployment";

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Saved {
    revision: u64,
    network: DeploymentNetwork,
    // None 表示继承，空列表明确禁止环境中的例外。
    origins: Option<Vec<String>>,
}

fn load(db: &Connection) -> R<(Saved, Option<String>)> {
    let previous = setting(db, KEY).optional()?;
    let saved = match &previous {
        Some(raw) => decode(raw)?,
        None => Saved::default(),
    };
    Ok((saved, previous))
}

impl App {
    pub(crate) fn deployment_network(&self) -> R<DeploymentNetwork> {
        Ok(load(&connect(&self.root)?)?.0.network)
    }
}

impl Saved {
    fn origins(&self) -> Vec<String> {
        self.origins.clone().unwrap_or_else(|| {
            // 旧环境只匹配规范化的精确源，不把无效值中的凭据或路径带入响应。
            config("WEBHOOK_ALLOWED_ORIGINS")
                .and_then(|v| v.into_string().ok())
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().trim_end_matches('/'))
                .filter_map(|s| webhook_target::origin(s).ok().filter(|v| v == s))
                .collect()
        })
    }
}

pub(crate) fn webhook_origins(db: &Connection) -> R<String> {
    Ok(load(db)?.0.origins().join(","))
}

fn status_view(c: &Ctx, saved: Saved) -> R<DeploymentSettings> {
    let mut runtime = c
        .app
        .and_then(|app| app.network.get())
        .cloned()
        .ok_or_else(|| blocked("listeners unavailable"))?;
    runtime.tls_profiles = deployment_network::tls_profiles();
    let backup_configured = config("BACKUP_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir())
        .and_then(|p| p.canonicalize().ok())
        .is_some_and(|p| crate::maintenance::check_backup_parent(c.root, &p).is_ok());
    Ok(DeploymentSettings {
        revision: saved.revision,
        webhook_origins: saved.origins(),
        inherit_webhooks: saved.origins.is_none(),
        network: Some(saved.network),
        runtime: Some(runtime),
        database: c.db.dialect("sqlite", "postgres").into(),
        storage_ready: ["repos", "blobs", "pending", "tmp"]
            .iter()
            .all(|p| c.root.join(p).is_dir()),
        backup_configured,
        bootstrap_configured: config("BOOTSTRAP").is_some() || config("BOOTSTRAP_FILE").is_some(),
        webhook_ca_configured: config("WEBHOOK_CA_FILE").is_some(),
    })
}

pub(crate) fn get_deployment_settings(c: &Ctx, _: Empty) -> R<DeploymentSettings> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    status_view(c, load(c.db)?.0)
}

pub(crate) fn update_deployment_settings(c: &Ctx, patch: DeploymentPatch) -> R<DeploymentSettings> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    let (mut saved, previous) = load(c.db)?;
    ensure!(saved.revision == patch.revision, stale());
    let action = match patch
        .change
        .ok_or_else(|| bad("missing deployment change"))?
    {
        Change::Network(network) => {
            deployment_network::validate(&network)?;
            saved.network = network;
            "deployment.network.updated"
        }
        Change::Webhooks(policy) => {
            saved.origins = if policy.inherit_webhooks {
                ensure!(
                    policy.webhook_origins.is_empty(),
                    bad("inherited webhook origins")
                );
                None
            } else {
                ensure!(
                    policy.webhook_origins.len() <= 64,
                    bad("too many webhook origins")
                );
                let mut origins = Vec::new();
                for item in policy.webhook_origins {
                    let origin = webhook_target::origin(&item)?;
                    ensure!(!origins.contains(&origin), bad("duplicate webhook origin"));
                    origins.push(origin);
                }
                Some(origins)
            };
            "deployment.webhooks.updated"
        }
    };
    saved.revision = saved.revision.checked_add(1).ok_or_else(stale)?;
    let value = encode(&saved)?;
    let changed = match previous {
        Some(raw) => c.db.execute(
            "UPDATE settings SET value=? WHERE key=? AND value=?",
            params![value, KEY, raw],
        )?,
        None => c.db.execute(
            "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
            params![KEY, value],
        )?,
    };
    ensure!(changed == 1, stale());
    c.access_log(action, "")?;
    status_view(c, saved)
}
