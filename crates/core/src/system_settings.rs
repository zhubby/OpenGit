// [INPUT]: 实例 settings 表、首次保存前的 OPENGIT_* 默认值及管理员提交的完整版本
// [OUTPUT]: 已校验的传输、订阅、通用请求、维护和存储配置和仅含 Web 开流参数的投影
// [POS]: 使用同一事务核对版本、保存并审计，store 在事务提交成功后更新在线配置
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;

const KEY: &str = "system_limits";

fn initial<T: std::str::FromStr>(key: &str, default: T) -> R<T> {
    crate::config(key).map_or(Ok(default), |s| {
        s.to_string_lossy()
            .parse()
            .map_err(|_| anyhow::anyhow!("invalid OPENGIT_{key}"))
    })
}

fn validate(x: &SystemSettings) -> R<()> {
    for (value, min, max, field) in [
        (
            x.verify_interval_seconds.unwrap_or_default(),
            0,
            31_536_000,
            "verify_interval_seconds",
        ),
        (
            x.gc_interval_seconds.unwrap_or_default(),
            0,
            31_536_000,
            "gc_interval_seconds",
        ),
        (
            x.ref_retention_days.unwrap_or_default(),
            1,
            3650,
            "ref_retention_days",
        ),
        (x.git_transfers, 1, 512, "git_transfers"),
        (x.lfs_transfers, 1, 512, "lfs_transfers"),
        (x.file_transfers, 1, 512, "file_transfers"),
        (x.archive_transfers, 1, 128, "archive_transfers"),
        (x.total_transfers, 1, 1024, "total_transfers"),
        (x.transfer_wait_ms, 0, 30_000, "transfer_wait_ms"),
        (x.subscriptions, 1, 2048, "subscriptions"),
        (x.subscription_queries, 1, 16, "subscription_queries"),
        (x.web_subscriptions, 1, 2048, "web_subscriptions"),
        (x.web_readers, 1, 4096, "web_readers"),
        (x.retry_seconds, 1, 300, "retry_seconds"),
        (x.requests_per_minute, 0, 10_000_000, "requests_per_minute"),
    ] {
        ensure!((min..=max).contains(&value), bad(field));
    }
    ensure!(
        x.min_free_bytes.unwrap_or_default() <= 9_007_199_254_740_991,
        bad("min_free_bytes")
    );
    Ok(())
}

pub(crate) fn load(db: &Connection) -> R<SystemSettings> {
    resolve(setting(db, KEY).optional()?.as_deref())
}

fn resolve(stored: Option<&str>) -> R<SystemSettings> {
    let mut settings = if let Some(value) = stored {
        decode(value)?
    } else {
        SystemSettings {
            revision: 0,
            git_transfers: initial("GIT_TRANSFERS", 16)?,
            lfs_transfers: initial("LFS_TRANSFERS", 32)?,
            file_transfers: initial("FILE_TRANSFERS", 64)?,
            archive_transfers: initial("ARCHIVE_TRANSFERS", 8)?,
            total_transfers: initial("TOTAL_TRANSFERS", 96)?,
            transfer_wait_ms: initial("TRANSFER_WAIT_MS", 1500)?,
            subscriptions: initial("SUBSCRIPTIONS", 64)?,
            subscription_queries: initial("SUBSCRIPTION_QUERIES", 4)?,
            web_subscriptions: initial("WEB_SUBSCRIPTIONS", 64)?,
            web_readers: initial("WEB_READERS", 256)?,
            retry_seconds: initial("RETRY_SECONDS", 15)?,
            requests_per_minute: initial("RATE_PER_MINUTE", 6000)?,
            ..Default::default()
        }
    };
    // 升级前保存的 JSON 可能缺少后加的字段，显式设置的 0 必须保留。
    if settings.verify_interval_seconds.is_none() {
        settings.verify_interval_seconds = Some(initial("VERIFY_INTERVAL_SECONDS", 0)?);
    }
    if settings.gc_interval_seconds.is_none() {
        settings.gc_interval_seconds = Some(initial("GC_INTERVAL_SECONDS", 0)?);
    }
    if settings.ref_retention_days.is_none() {
        settings.ref_retention_days = Some(
            crate::config("REF_RETENTION_DAYS")
                .and_then(|x| x.to_string_lossy().parse::<i64>().ok())
                .unwrap_or(30)
                .clamp(1, 3650) as u32,
        );
    }
    if settings.min_free_bytes.is_none() {
        settings.min_free_bytes = Some(crate::security::default_reserve()?);
    }
    validate(&settings)?;
    Ok(settings)
}

pub(crate) fn get_system_settings(c: &Ctx, _: Empty) -> R<SystemSettings> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    Ok(c.app.ok_or_else(denied)?.stream_limits.settings())
}

pub(crate) fn update_system_settings(c: &Ctx, mut x: SystemSettings) -> R<SystemSettings> {
    c.unrestricted()?;
    ensure!(c.admin, denied());
    // 旧版 RPC 客户端省略的字段沿用数据库当前值。
    let previous = setting(c.db, KEY).optional()?;
    let current = resolve(previous.as_deref())?;
    ensure!(x.revision == current.revision, stale());
    x.verify_interval_seconds = x
        .verify_interval_seconds
        .or(current.verify_interval_seconds);
    x.gc_interval_seconds = x.gc_interval_seconds.or(current.gc_interval_seconds);
    x.ref_retention_days = x.ref_retention_days.or(current.ref_retention_days);
    x.min_free_bytes = x.min_free_bytes.or(current.min_free_bytes);
    validate(&x)?;
    // 允许管理员降低过高的预留值，仍要求卷有可用空间。
    crate::security::space_with_reserve(c.root, 0, 0)?;
    // Web 页面和保存操作都要多次校验身份。保留旧环境变量的小值，仅限制新保存的配置。
    ensure!(
        x.requests_per_minute == 0 || x.requests_per_minute >= 60,
        bad("requests_per_minute")
    );
    x.revision = current.revision.checked_add(1).ok_or_else(stale)?;
    let value = encode(&x)?;
    let changed = match previous {
        None => c.db.execute(
            "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
            params![KEY, value],
        )?,
        Some(raw) => c.db.execute(
            "UPDATE settings SET value=? WHERE key=? AND value=?",
            params![value, KEY, raw],
        )?,
    };
    ensure!(changed == 1, stale());
    c.access_log("system.settings.updated", "")?;
    Ok(x)
}

pub(crate) fn get_event_stream_limits(c: &Ctx, _: Empty) -> R<EventStreamLimits> {
    let settings = c.app.ok_or_else(denied)?.stream_limits.settings();
    Ok(EventStreamLimits {
        web_subscriptions: settings.web_subscriptions,
        web_readers: settings.web_readers,
        retry_seconds: settings.retry_seconds,
    })
}
