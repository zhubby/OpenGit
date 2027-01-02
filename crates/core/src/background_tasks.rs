// [INPUT]: 实例配置、服务进程的 Tokio 任务集和各领域的常驻循环
// [OUTPUT]: 合并、Webhook、邮件、增量和全量搜索索引与可在线启停的定时维护的统一启动、故障隔离与退避重启
// [POS]: 服务进程负责生命周期，各领域负责持久化、鉴权、并发限制和业务重试，搜索构建使用派生数据事务，SQLite 分批续租并释放写锁
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::App;
use crate::platform_tasks;
use crate::scheduler::{self, PlatformJob};
use opengit_proto::api::MaintenanceRequest;
use serde::Deserialize;
use std::time::Duration;
use tokio::{task::JoinSet, time::Instant};
use tokio_util::sync::CancellationToken;

impl App {
    /// 服务启动时注册一次，所有常驻任务随服务任务集关闭。
    pub fn start_background_tasks(
        &self,
        services: &mut JoinSet<anyhow::Result<()>>,
        shutdown: CancellationToken,
    ) {
        let queue = self.clone();
        let merge_queue = PlatformJob::new("merge queue", move || {
            Box::pin(queue.clone().process_queue())
        });
        let merge_shutdown = shutdown.clone();
        services.spawn(supervise(
            "merge queue",
            move || {
                let job = merge_queue.clone();
                let shutdown = merge_shutdown.clone();
                async move {
                    if let Err(error) = scheduler::run_worker(job, shutdown).await {
                        eprintln!("background worker merge queue failed: {error}");
                    }
                }
            },
            shutdown.clone(),
        ));

        let mail = self.clone();
        let deliveries = PlatformJob::new("email", move || Box::pin(mail.clone().process_mail()));
        let mail_shutdown = shutdown.clone();
        services.spawn(supervise(
            "email",
            move || {
                let job = deliveries.clone();
                let shutdown = mail_shutdown.clone();
                async move {
                    if let Err(error) = scheduler::run_worker(job, shutdown).await {
                        eprintln!("background worker email failed: {error}");
                    }
                }
            },
            shutdown.clone(),
        ));

        let hooks = self.clone();
        let webhooks = PlatformJob::new("webhooks", move || {
            Box::pin(hooks.clone().process_webhooks())
        });
        let webhook_shutdown = shutdown.clone();
        services.spawn(supervise(
            "webhooks",
            move || {
                let job = webhooks.clone();
                let shutdown = webhook_shutdown.clone();
                async move {
                    if let Err(error) = scheduler::run_worker(job, shutdown).await {
                        eprintln!("background worker webhooks failed: {error}");
                    }
                }
            },
            shutdown.clone(),
        ));

        // 即使启动时两个周期均关闭，仍需等待管理员在线启用。
        let upkeep = self.clone();
        let maintenance = PlatformJob::new("maintenance", move || {
            Box::pin(upkeep.clone().process_maintenance())
        });
        let maintenance_shutdown = shutdown.clone();
        services.spawn(supervise(
            "maintenance",
            move || {
                let job = maintenance.clone();
                let shutdown = maintenance_shutdown.clone();
                async move {
                    if let Err(error) = scheduler::run_worker(job, shutdown).await {
                        eprintln!("background worker maintenance failed: {error}");
                    }
                }
            },
            shutdown.clone(),
        ));

        let task_app = self.clone();
        let task_shutdown = shutdown.clone();
        services.spawn(supervise(
            "platform tasks",
            move || {
                let app = task_app.clone();
                let shutdown = task_shutdown.clone();
                async move {
                    let worker_shutdown = shutdown.clone();
                    let job = PlatformJob::new("platform tasks", move || {
                        Box::pin(app.clone().process_platform_tasks(shutdown.clone()))
                    });
                    if let Err(error) = scheduler::run_worker(job, worker_shutdown).await {
                        eprintln!("background worker platform tasks failed: {error}");
                    }
                }
            },
            shutdown,
        ));
    }

    /// Consume the durable control-plane queue. Domain executors can be added
    /// here without giving Web its own queue, lease or retry loop.
    async fn process_platform_tasks(self, shutdown: CancellationToken) {
        loop {
            if shutdown.is_cancelled() {
                return;
            }
            let claimed = self
                .execute_task(|c| {
                    let maintenance = platform_tasks::claim(c, Some("maintenance.gc"))?;
                    if maintenance.is_some() {
                        Ok(maintenance)
                    } else {
                        platform_tasks::claim(c, Some("search.index"))
                    }
                })
                .await;
            let Some(task) = (match claimed {
                Ok(task) => task,
                Err(error) => {
                    eprintln!("platform task claim failed: {error}");
                    None
                }
            }) else {
                tokio::select! {
                    _ = shutdown.cancelled() => return,
                    _ = platform_tasks::task_poll_delay() => (),
                }
                continue;
            };

            self.execute_claimed_platform_task(task, shutdown.clone())
                .await;
        }
    }

    async fn execute_claimed_platform_task(
        &self,
        task: platform_tasks::ClaimedTask,
        shutdown: CancellationToken,
    ) {
        let renew_shutdown = CancellationToken::new();
        let renew_app = self.clone();
        let renew_task = tokio::spawn({
            let task = task.clone();
            let renew_shutdown = renew_shutdown.clone();
            async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(20));
                ticker.tick().await;
                loop {
                    tokio::select! {
                        _ = renew_shutdown.cancelled() => return,
                        _ = ticker.tick() => {
                            match renew_app.execute_task({
                                let task = task.clone();
                                move |c| platform_tasks::renew(c, &task)
                            }).await {
                                Ok(true) => (),
                                Ok(false) | Err(_) => return,
                            }
                        }
                    }
                }
            }
        });

        let result = tokio::select! {
            _ = shutdown.cancelled() => None,
            result = self.run_platform_task(&task) => Some(result),
        };
        renew_shutdown.cancel();
        let _ = renew_task.await;

        match result {
            None => {
                // Leave the durable lease for expiry recovery. Marking a task
                // failed during process shutdown would lose retryable work.
            }
            Some(Ok(())) => {
                let _ = self
                    .execute_task(move |c| platform_tasks::complete(c, &task))
                    .await;
            }
            Some(Err(error)) => {
                eprintln!(
                    "platform task {} attempt {} failed: {error}",
                    task.id, task.attempts
                );
                let message = error.to_string();
                let failed_index = if task.kind == "search.index" {
                    #[derive(Deserialize)]
                    struct Payload {
                        #[serde(default)]
                        repo: String,
                        #[serde(default)]
                        revision: String,
                    }
                    serde_json::from_str::<Payload>(&task.payload)
                        .ok()
                        .filter(|payload| !payload.repo.is_empty() && !payload.revision.is_empty())
                } else {
                    None
                };
                let _ = self
                    .execute_task(move |c| {
                        if !platform_tasks::fail(c, &task, &message)? {
                            return Ok(false);
                        }
                        if let Some(payload) = failed_index {
                            crate::search_index::mark_failed(
                                c,
                                &payload.repo,
                                &payload.revision,
                                &message,
                            )?;
                        }
                        Ok(true)
                    })
                    .await;
            }
        }
    }

    async fn run_platform_task(&self, task: &platform_tasks::ClaimedTask) -> anyhow::Result<()> {
        match task.kind.as_str() {
            "maintenance.gc" => {
                #[derive(Deserialize, Default)]
                #[serde(deny_unknown_fields)]
                struct Payload {
                    #[serde(default)]
                    repo: String,
                }
                let payload: Payload = serde_json::from_str(&task.payload)
                    .map_err(|_| anyhow::anyhow!("invalid maintenance task payload"))?;
                self.maintain(
                    None,
                    MaintenanceRequest {
                        gc: true,
                        repo: payload.repo,
                    },
                )
                .await
                .map(|_| ())
                .map_err(|status| anyhow::anyhow!(status.to_string()))
            }
            "search.index" => {
                #[derive(Deserialize, Default)]
                #[serde(deny_unknown_fields)]
                struct Payload {
                    #[serde(default)]
                    repo: String,
                    #[serde(default)]
                    revision: String,
                    #[serde(default)]
                    full: bool,
                }
                let payload: Payload = serde_json::from_str(&task.payload)
                    .map_err(|_| anyhow::anyhow!("invalid search index task payload"))?;
                if payload.revision.is_empty() {
                    return Err(anyhow::anyhow!("search index task requires revision"));
                }
                if !payload.repo.is_empty() {
                    let repo = payload.repo.clone();
                    let revision = payload.revision.clone();
                    let full = payload.full;
                    let start = self
                        .execute_search(move |c| {
                            let repo = c.lookup(&repo)?;
                            c.protect(&repo.id)?;
                            crate::search_index::begin(c, &repo, &revision, full)
                        })
                        .await
                        .map_err(|status| anyhow::anyhow!(status.to_string()))?;
                    if let Some(start) = start {
                        let mut cursor = crate::search_index::BuildCursor::default();
                        loop {
                            let repo = payload.repo.clone();
                            let revision = payload.revision.clone();
                            let previous = start.previous_revision.clone();
                            let lease = task.clone();
                            let next = self
                                .execute_search(move |c| {
                                    let repo = c.lookup(&repo)?;
                                    c.protect(&repo.id)?;
                                    let batch = if c.db.postgres() {
                                        usize::MAX
                                    } else {
                                        // 按令牌和有效期复核同一次领取，过期任务不能继续写下一批。
                                        anyhow::ensure!(
                                            platform_tasks::renew(c, &lease)?,
                                            "index lease lost"
                                        );
                                        128
                                    };
                                    let done = cursor.advance(
                                        c,
                                        &repo,
                                        &revision,
                                        previous.as_deref(),
                                        batch,
                                    )?;
                                    Ok((!done).then_some(cursor))
                                })
                                .await
                                .map_err(|status| anyhow::anyhow!(status.to_string()))?;
                            let Some(next) = next else { break };
                            cursor = next;
                        }
                    }
                }
                Ok(())
            }
            // These handlers still depend on the Web session database and the
            // isolated import process. Keep the failure explicit until their
            // execution resources are owned by the Rust service.
            kind => Err(anyhow::anyhow!("task kind {kind} has no Rust executor")),
        }
    }
}

fn restart_delay(previous: Duration, uptime: Duration) -> Duration {
    if previous.is_zero() || uptime >= Duration::from_secs(60) {
        scheduler::retry_delay(0)
    } else {
        (previous * 2).min(Duration::from_secs(30))
    }
}

/// 由服务入口在 gRPC 和信号任务结束后统一停止后台 worker。
pub async fn shutdown_background_tasks(
    workers: &mut JoinSet<anyhow::Result<()>>,
    shutdown: CancellationToken,
) {
    shutdown.cancel();
    let deadline = tokio::time::sleep(Duration::from_secs(5));
    tokio::pin!(deadline);
    while !workers.is_empty() {
        tokio::select! {
            _ = &mut deadline => {
                eprintln!("background workers did not stop within 5 seconds, aborting");
                scheduler::shutdown_workers(workers).await;
                break;
            }
            result = workers.join_next() => {
                if let Some(Err(error)) = result {
                    eprintln!("background worker stopped during shutdown: {error}");
                }
            }
        }
    }
}

async fn supervise<F>(
    name: &'static str,
    run: impl Fn() -> F,
    shutdown: CancellationToken,
) -> anyhow::Result<()>
where
    F: Future<Output = ()> + Send + 'static,
{
    // 每个循环独立退避。服务关闭时丢弃内层任务集，取消正在运行的循环。
    let mut worker = JoinSet::new();
    let mut delay = Duration::ZERO;
    loop {
        let started = Instant::now();
        worker.spawn(run());
        let reason = tokio::select! {
            result = worker.join_next() => match result {
                Some(Ok(())) => "exited",
                Some(Err(error)) if error.is_panic() => "panicked",
                Some(Err(_)) => "cancelled",
                None => anyhow::bail!("missing background task: {name}"),
            },
            _ = shutdown.cancelled() => {
                // 让 Apalis handler 先观察取消信号并调用 worker.stop()，再回收监督任务。
                match worker.join_next().await {
                    Some(Ok(())) | Some(Err(_)) | None => return Ok(()),
                }
            },
        };
        delay = restart_delay(delay, started.elapsed());
        eprintln!("background task {name} {reason}, restarting in {delay:?}");
        tokio::select! {
            _ = tokio::time::sleep(delay) => (),
            _ = shutdown.cancelled() => return Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{sync::mpsc, time::timeout};

    #[test]
    fn repeated_exits_back_off_until_a_stable_run() {
        let mut delay = Duration::ZERO;
        for seconds in [1, 2, 4, 8, 16, 30, 30] {
            delay = restart_delay(delay, Duration::from_secs(59));
            assert_eq!(delay, Duration::from_secs(seconds));
        }
        assert_eq!(
            restart_delay(delay, Duration::from_secs(60)),
            Duration::from_secs(1)
        );
    }

    #[tokio::test]
    async fn maintenance_waits_for_online_scheduling_and_stops_with_service() -> anyhow::Result<()>
    {
        let root = tempfile::tempdir()?;
        let app = App::open(root.path())?;
        let mut services = JoinSet::new();
        let shutdown = CancellationToken::new();
        app.start_background_tasks(&mut services, shutdown.clone());
        assert_eq!(services.len(), 5);
        shutdown_background_tasks(&mut services, shutdown).await;
        assert!(services.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn restart_isolated_after_exit_and_panic_until_shutdown() {
        let mut services = JoinSet::new();
        let (live, mut observed) = mpsc::unbounded_channel();
        services.spawn(supervise(
            "healthy",
            move || {
                let live = live.clone();
                async move {
                    live.send(()).unwrap();
                    std::future::pending().await
                }
            },
            CancellationToken::new(),
        ));
        let (attempts, mut starts) = mpsc::unbounded_channel();
        let attempt = std::sync::atomic::AtomicUsize::new(0);
        services.spawn(supervise(
            "unstable",
            move || {
                let attempts = attempts.clone();
                let n = attempt.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                async move {
                    attempts.send(Instant::now()).unwrap();
                    match n {
                        0 => (),
                        1 => panic!("test worker failure"),
                        _ => std::future::pending().await,
                    }
                }
            },
            CancellationToken::new(),
        ));
        timeout(Duration::from_secs(10), async {
            observed.recv().await.unwrap();
            let first = starts.recv().await.unwrap();
            let second = starts.recv().await.unwrap();
            let third = starts.recv().await.unwrap();
            assert!(second - first >= Duration::from_secs(1));
            assert!(third - second >= Duration::from_secs(2));
            services.shutdown().await;
            assert_eq!(observed.recv().await, None);
            assert_eq!(starts.recv().await, None);
        })
        .await
        .unwrap();
    }
}
