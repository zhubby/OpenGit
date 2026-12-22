// [INPUT]: 服务端实例级后台循环和可复用的任务类别
// [OUTPUT]: Apalis worker 统一提供并发、worker 生命周期、任务事件和优雅停止
// [POS]: 平台调度入口。领域模块保留持久状态与业务重试，不能自行创建 Tokio 常驻循环
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use apalis::prelude::*;
use std::{future::Future, pin::Pin, sync::Arc, time::Duration};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

/// 需要服务端统一托管的领域循环。
#[derive(Clone)]
pub(crate) struct PlatformJob {
    pub name: &'static str,
    pub run: Arc<dyn Fn() -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>,
}

impl PlatformJob {
    pub fn new(
        name: &'static str,
        run: impl Fn() -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync + 'static,
    ) -> Self {
        Self {
            name,
            run: Arc::new(run),
        }
    }
}

/// Apalis worker 的统一运行包装器。
///
/// Apalis 的 `MemoryStorage` 只作为 worker 生命周期和任务事件入口，领域任务状态仍由
/// OpenGit 现有 SQLite/PostgreSQL 事务保存。这样保留已有格式、租约和幂等约束，同时让
/// 并发、优雅停止和 worker 事件使用成熟的任务框架。
pub(crate) async fn run_worker(
    job: PlatformJob,
    shutdown: CancellationToken,
) -> anyhow::Result<()> {
    let mut storage = MemoryStorage::new();
    storage
        .push(())
        .await
        .map_err(|error| anyhow::anyhow!(error.to_string()))?;

    async fn dispatch(
        (): (),
        job: Data<PlatformJob>,
        worker: WorkerContext,
        shutdown: Data<CancellationToken>,
    ) -> Result<(), BoxDynError> {
        tokio::select! {
            _ = shutdown.cancelled() => (),
            _ = (job.run)() => (),
        }
        worker
            .stop()
            .map_err(|error| Box::new(error) as BoxDynError)
    }

    let worker = WorkerBuilder::new(job.name)
        .backend(storage)
        .data(job)
        .data(shutdown)
        .build(dispatch);
    worker
        .run()
        .await
        .map_err(|error| anyhow::anyhow!(error.to_string()))
}

/// 由服务入口统一关闭所有 worker。
pub(crate) async fn shutdown_workers(workers: &mut JoinSet<anyhow::Result<()>>) {
    workers.shutdown().await;
}

pub(crate) fn retry_delay(attempt: u32) -> Duration {
    Duration::from_secs(2_u64.saturating_pow(attempt.min(4)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_delay_is_bounded() {
        assert_eq!(retry_delay(0), Duration::from_secs(1));
        assert_eq!(retry_delay(4), Duration::from_secs(16));
        assert_eq!(retry_delay(8), Duration::from_secs(16));
    }
}
