// [INPUT]: 已校验的系统配置版本、传输类别、事件订阅和内部查询
// [OUTPUT]: 动态并发许可、按总传输上限有界的短时等待队列和实际活跃流数及维护计划变更通知
// [POS]: 实例内原子检查分类与总量，降额不打断在途操作，取消或完成时自动归还
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::{Status, SystemSettings, full};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Notify, watch},
    time::Instant,
};

#[derive(Clone, Copy)]
pub(crate) enum Transfer {
    Git,
    Lfs,
    File,
    Archive,
}

impl Transfer {
    fn busy(self) -> Status {
        match self {
            // HTTP LFS 将 ResourceExhausted 映射为对象过大，繁忙必须保留 503。
            Self::Lfs => Status::unavailable("streams busy"),
            _ => full(),
        }
    }
}

pub(crate) struct StreamLimits {
    state: Mutex<State>,
    query_available: Notify,
    settings_tx: watch::Sender<SystemSettings>,
}

#[derive(Default)]
struct State {
    settings: SystemSettings,
    transfers: [u32; 4],
    subscriptions: u32,
    queries: u32,
    queue: VecDeque<Arc<Waiter>>,
}

struct Waiter {
    kind: Transfer,
    start: Instant,
    wake: Notify,
}

impl State {
    fn total(&self) -> u32 {
        self.transfers.iter().sum()
    }

    fn available(&self, kind: Transfer) -> bool {
        let limit = match kind {
            Transfer::Git => self.settings.git_transfers,
            Transfer::Lfs => self.settings.lfs_transfers,
            Transfer::File => self.settings.file_transfers,
            Transfer::Archive => self.settings.archive_transfers,
        };
        self.transfers[kind as usize] < limit && self.total() < self.settings.total_transfers
    }

    fn wait_time(&self) -> Duration {
        Duration::from_millis(self.settings.transfer_wait_ms.into())
    }

    // 只在当前能够放行的请求间按到达顺序排队，避免一类饱和阻塞其他传输。
    fn next(&self) -> Option<&Arc<Waiter>> {
        let now = Instant::now();
        self.queue
            .iter()
            .find(|w| self.available(w.kind) && now < w.start + self.wait_time())
    }

    fn wake_next(&self) {
        if let Some(waiter) = self.next() {
            waiter.wake.notify_one();
        }
    }
}

impl StreamLimits {
    pub(crate) fn new(settings: SystemSettings) -> Self {
        Self {
            state: Mutex::new(State {
                settings,
                ..State::default()
            }),
            query_available: Notify::new(),
            settings_tx: watch::channel(settings).0,
        }
    }

    pub(crate) fn settings(&self) -> SystemSettings {
        self.state.lock().unwrap().settings
    }

    pub(crate) fn watch_settings(&self) -> watch::Receiver<SystemSettings> {
        self.settings_tx.subscribe()
    }

    pub(crate) fn apply(&self, settings: SystemSettings) {
        let mut state = self.state.lock().unwrap();
        if settings.revision <= state.settings.revision {
            return;
        }
        state.settings = settings;
        self.settings_tx.send_replace(settings);
        // 包括等待时长的变更。截止时间始终从原入队时间计算。
        for waiter in &state.queue {
            waiter.wake.notify_one();
        }
        drop(state);
        self.query_available.notify_waiters();
    }

    pub(crate) fn active_streams(&self) -> u64 {
        let state = self.state.lock().unwrap();
        u64::from(state.total()) + u64::from(state.subscriptions)
    }

    pub(crate) fn subscribe(self: &Arc<Self>) -> Result<Permit, Status> {
        let mut state = self.state.lock().unwrap();
        if state.subscriptions >= state.settings.subscriptions {
            let mut error = full();
            error.metadata_mut().insert(
                "x-opengit-stream-limit",
                tonic::metadata::MetadataValue::from_static("capacity"),
            );
            return Err(error);
        }
        state.subscriptions += 1;
        Ok(Permit(self.clone(), Slot::Subscription))
    }

    pub(crate) async fn subscription_query(self: &Arc<Self>) -> Result<Permit, Status> {
        loop {
            // 先登记唤醒，再检查容量，避免并发归还多个许可时合并通知。
            let ready = self.query_available.notified();
            tokio::pin!(ready);
            ready.as_mut().enable();
            {
                let mut state = self.state.lock().unwrap();
                if state.queries < state.settings.subscription_queries {
                    state.queries += 1;
                    return Ok(Permit(self.clone(), Slot::Query));
                }
            }
            ready.await;
        }
    }

    pub(crate) async fn transfer(self: &Arc<Self>, kind: Transfer) -> Result<Permit, Status> {
        let queued = {
            let mut state = self.state.lock().unwrap();
            if state.available(kind) && state.next().is_none() {
                state.transfers[kind as usize] += 1;
                return Ok(Permit(self.clone(), Slot::Transfer(kind)));
            }
            if state.settings.transfer_wait_ms == 0
                || state.queue.len() >= state.settings.total_transfers as usize
            {
                return Err(kind.busy());
            }
            let waiter = Arc::new(Waiter {
                kind,
                start: Instant::now(),
                wake: Notify::new(),
            });
            state.queue.push_back(waiter.clone());
            Queued {
                limits: self,
                waiter,
            }
        };
        loop {
            let deadline = {
                let mut state = self.state.lock().unwrap();
                let deadline = queued.waiter.start + state.wait_time();
                if Instant::now() >= deadline {
                    return Err(kind.busy());
                }
                if state.next().is_some_and(|w| Arc::ptr_eq(w, &queued.waiter)) {
                    state.transfers[kind as usize] += 1;
                    return Ok(Permit(self.clone(), Slot::Transfer(kind)));
                }
                deadline
            };
            let _ = tokio::time::timeout_at(deadline, queued.waiter.wake.notified()).await;
        }
    }
}

struct Queued<'a> {
    limits: &'a StreamLimits,
    waiter: Arc<Waiter>,
}

impl Drop for Queued<'_> {
    fn drop(&mut self) {
        // 获准、超时和客户端取消都必须从队列移除，继续唤醒下一个可用请求。
        let mut state = self.limits.state.lock().unwrap();
        state.queue.retain(|w| !Arc::ptr_eq(w, &self.waiter));
        state.wake_next();
    }
}

enum Slot {
    Transfer(Transfer),
    Subscription,
    Query,
}

pub(crate) struct Permit(Arc<StreamLimits>, Slot);

impl Drop for Permit {
    fn drop(&mut self) {
        let mut state = self.0.state.lock().unwrap();
        match self.1 {
            Slot::Subscription => state.subscriptions -= 1,
            Slot::Query => {
                state.queries -= 1;
                self.0.query_available.notify_one();
            }
            Slot::Transfer(kind) => {
                state.transfers[kind as usize] -= 1;
                state.wake_next();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{task::JoinHandle, time::timeout};
    use tonic::Code;

    fn settings() -> SystemSettings {
        SystemSettings {
            revision: 1,
            git_transfers: 1,
            lfs_transfers: 1,
            file_transfers: 1,
            archive_transfers: 1,
            total_transfers: 2,
            transfer_wait_ms: 30_000,
            subscriptions: 1,
            subscription_queries: 1,
            ..Default::default()
        }
    }

    const DEADLINE: Duration = Duration::from_secs(2);
    type Pending = JoinHandle<Result<Permit, Status>>;

    async fn enqueue(limits: &Arc<StreamLimits>, kind: Transfer) -> Pending {
        let count = limits.state.lock().unwrap().queue.len();
        let cloned = limits.clone();
        let task = tokio::spawn(async move { cloned.transfer(kind).await });
        timeout(DEADLINE, async {
            while limits.state.lock().unwrap().queue.len() == count {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        task
    }

    #[tokio::test]
    async fn class_and_total_limits_are_atomic_and_lfs_preserves_http_busy() {
        let limits = Arc::new(StreamLimits::new(SystemSettings {
            transfer_wait_ms: 0,
            ..settings()
        }));
        let git = limits.transfer(Transfer::Git).await.unwrap();
        let status = limits.transfer(Transfer::Git).await.err().unwrap();
        assert_eq!(status.code(), Code::ResourceExhausted);
        let _file = limits.transfer(Transfer::File).await.unwrap();
        assert!(limits.transfer(Transfer::Archive).await.is_err());
        let status = limits.transfer(Transfer::Lfs).await.err().unwrap();
        assert_eq!(status.code(), Code::Unavailable);
        assert_eq!(status.message(), "streams busy");
        assert_eq!(limits.active_streams(), 2);
        drop(git);
        let _lfs = limits.transfer(Transfer::Lfs).await.unwrap();
        assert_eq!(limits.active_streams(), 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn concurrent_file_and_lfs_requests_fill_exactly_the_configured_capacity() {
        let limits = Arc::new(StreamLimits::new(SystemSettings {
            file_transfers: 64,
            lfs_transfers: 32,
            total_transfers: 96,
            transfer_wait_ms: 0,
            ..settings()
        }));
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..128 {
            for kind in [Transfer::File, Transfer::Lfs] {
                let limits = limits.clone();
                tasks.spawn(async move { limits.transfer(kind).await.ok() });
            }
        }
        let mut active = Vec::new();
        while let Some(result) = tasks.join_next().await {
            if let Some(permit) = result.unwrap() {
                active.push(permit);
            }
        }
        assert_eq!(active.len(), 96);
        assert_eq!(limits.active_streams(), 96);
        assert_eq!(limits.state.lock().unwrap().transfers, [0, 32, 64, 0]);
        assert!(limits.transfer(Transfer::Archive).await.is_err());
        drop(active);
        assert_eq!(limits.active_streams(), 0);
    }

    #[tokio::test]
    async fn full_class_does_not_block_other_classes_or_reserve_total_capacity() {
        let limits = Arc::new(StreamLimits::new(settings()));
        let git = limits.transfer(Transfer::Git).await.unwrap();
        let older = enqueue(&limits, Transfer::Git).await;
        let file = limits.transfer(Transfer::File).await.unwrap();
        let newer = enqueue(&limits, Transfer::Archive).await;
        assert_eq!(limits.active_streams(), 2);
        drop(file);
        let _archive = timeout(DEADLINE, newer).await.unwrap().unwrap().unwrap();
        assert!(!older.is_finished());
        drop(git);
        let _next_git = timeout(DEADLINE, older).await.unwrap().unwrap().unwrap();
        assert_eq!(limits.active_streams(), 2);
    }

    #[tokio::test]
    async fn queue_is_bounded_and_cancellation_preserves_fifo() {
        let limits = Arc::new(StreamLimits::new(settings()));
        let git = limits.transfer(Transfer::Git).await.unwrap();
        let cancelled = enqueue(&limits, Transfer::Git).await;
        let first = enqueue(&limits, Transfer::Git).await;
        assert!(
            timeout(DEADLINE, limits.transfer(Transfer::Git))
                .await
                .unwrap()
                .is_err()
        );
        cancelled.abort();
        assert!(cancelled.await.is_err());
        let second = enqueue(&limits, Transfer::Git).await;
        drop(git);
        let granted = timeout(DEADLINE, first).await.unwrap().unwrap().unwrap();
        assert!(!second.is_finished());
        drop(granted);
        drop(timeout(DEADLINE, second).await.unwrap().unwrap().unwrap());
        assert_eq!(limits.active_streams(), 0);
        assert!(limits.state.lock().unwrap().queue.is_empty());
    }

    #[tokio::test]
    async fn resize_wakes_waiters_and_drains_without_disconnecting_or_reverting() {
        let limits = Arc::new(StreamLimits::new(settings()));
        let first = limits.transfer(Transfer::File).await.unwrap();
        let pending = enqueue(&limits, Transfer::File).await;
        limits.apply(SystemSettings {
            revision: 2,
            file_transfers: 2,
            ..settings()
        });
        let second = timeout(DEADLINE, pending).await.unwrap().unwrap().unwrap();
        let pending = enqueue(&limits, Transfer::Archive).await;
        limits.apply(SystemSettings {
            revision: 3,
            transfer_wait_ms: 0,
            total_transfers: 1,
            ..settings()
        });
        assert!(timeout(DEADLINE, pending).await.unwrap().unwrap().is_err());
        limits.apply(settings());
        limits.apply(SystemSettings {
            revision: 3,
            ..settings()
        });
        assert_eq!(limits.settings().total_transfers, 1);
        assert_eq!(limits.active_streams(), 2);
        drop(first);
        assert!(limits.transfer(Transfer::Archive).await.is_err());
        drop(second);
        let _archive = limits.transfer(Transfer::Archive).await.unwrap();
        assert_eq!(limits.active_streams(), 1);
    }

    #[tokio::test]
    async fn timeout_removes_waiter_and_keeps_transfer_active() {
        let limits = Arc::new(StreamLimits::new(SystemSettings {
            transfer_wait_ms: 10,
            ..settings()
        }));
        let _file = limits.transfer(Transfer::File).await.unwrap();
        let start = Instant::now();
        let result = timeout(DEADLINE, limits.transfer(Transfer::File))
            .await
            .unwrap();
        assert_eq!(result.err().unwrap().code(), Code::ResourceExhausted);
        assert!(start.elapsed() >= Duration::from_millis(10));
        assert!(limits.state.lock().unwrap().queue.is_empty());
        assert_eq!(limits.active_streams(), 1);
    }

    #[tokio::test]
    async fn subscriptions_and_internal_queries_are_independent_of_transfers() {
        let limits = Arc::new(StreamLimits::new(settings()));
        let _git = limits.transfer(Transfer::Git).await.unwrap();
        let _lfs = limits.transfer(Transfer::Lfs).await.unwrap();
        let _subscription = limits.subscribe().unwrap();
        let status = limits.subscribe().err().unwrap();
        assert_eq!(status.code(), Code::ResourceExhausted);
        assert_eq!(
            status.metadata().get("x-opengit-stream-limit").unwrap(),
            "capacity"
        );
        let query = limits.subscription_query().await.unwrap();
        assert_eq!(limits.active_streams(), 3);
        let pending = limits.subscription_query();
        tokio::pin!(pending);
        tokio::select! {
            biased;
            _ = &mut pending => panic!("query limit exceeded"),
            _ = tokio::task::yield_now() => {}
        }
        limits.apply(SystemSettings {
            revision: 2,
            subscriptions: 2,
            subscription_queries: 2,
            ..settings()
        });
        let _second = timeout(DEADLINE, pending).await.unwrap().unwrap();
        let _second_subscription = limits.subscribe().unwrap();
        assert_eq!(limits.active_streams(), 4);
        drop(query);
        let _third = timeout(DEADLINE, limits.subscription_query())
            .await
            .unwrap()
            .unwrap();
    }
}
