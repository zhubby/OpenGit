// [INPUT]: 管理接口的执行时长、Git 传输计数、卷容量和持久化巡检报告
// [OUTPUT]: 管理员与 Prometheus 可读的进程计数起点、采样时间、请求延迟、吞吐、动态限额下传输与订阅合计占用、错误、存储、动态维护周期及维护状态，独立抓取另含业务汇总
// [POS]: 实例内有界采样，计入鉴权失败和取消，排除后台事务与流式 RPC
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::{
    collections::VecDeque,
    sync::{Mutex, atomic::Ordering::Relaxed},
    time::Instant,
};

const SAMPLES: usize = 1024;

#[derive(Default)]
struct Counters {
    active: u64,
    peak: u64,
    requests: u64,
    errors: u64,
    total: u64,
    max: u64,
    recent: VecDeque<u64>,
}

impl Counters {
    fn complete(&mut self, latency: u64, failed: bool) {
        self.active -= 1;
        self.requests += 1;
        self.errors += u64::from(failed);
        self.max = self.max.max(latency);
        self.total = self.total.saturating_add(latency);
        if self.recent.len() == SAMPLES {
            self.recent.pop_front();
        }
        self.recent.push_back(latency);
    }

    fn snapshot(&self, uptime: Duration) -> Monitoring {
        let mut values: Vec<_> = self.recent.iter().copied().collect();
        values.sort_unstable();
        let rank = (values.len() * 95).div_ceil(100);
        Monitoring {
            uptime_seconds: uptime.as_secs(),
            requests: self.requests,
            errors: self.errors,
            active_requests: self.active,
            peak_requests: self.peak,
            requests_per_second: self.requests as f64 / uptime.as_secs_f64().max(0.000001),
            mean_latency_micros: self.total / self.requests.max(1),
            p95_latency_micros: values.get(rank.saturating_sub(1)).copied().unwrap_or(0),
            max_latency_micros: self.max,
            ..Default::default()
        }
    }
}

pub(crate) struct Monitor {
    start: Instant,
    started_unix_nano: u64,
    counters: Mutex<Counters>,
    scrape: Arc<tokio::sync::Semaphore>,
}

impl Default for Monitor {
    fn default() -> Self {
        Self {
            start: Instant::now(),
            started_unix_nano: std::time::UNIX_EPOCH
                .elapsed()
                .unwrap_or_default()
                .as_nanos() as u64,
            counters: Mutex::default(),
            scrape: Arc::new(tokio::sync::Semaphore::new(1)),
        }
    }
}

struct RequestGuard<'a> {
    monitor: &'a Monitor,
    start: Instant,
    failed: bool,
}
impl Drop for RequestGuard<'_> {
    fn drop(&mut self) {
        let elapsed = self.start.elapsed().as_micros() as u64;
        self.monitor
            .counters
            .lock()
            .unwrap()
            .complete(elapsed, self.failed);
    }
}

impl Monitor {
    pub(crate) async fn measure<T>(
        &self,
        work: impl Future<Output = Result<T, Status>>,
    ) -> Result<T, Status> {
        let mut guard = RequestGuard {
            monitor: self,
            start: Instant::now(),
            failed: true,
        };
        {
            let mut metrics = self.counters.lock().unwrap();
            metrics.active += 1;
            metrics.peak = metrics.peak.max(metrics.active);
        }
        let result = work.await;
        guard.failed = result.is_err();
        result
    }
}

fn snapshot(c: &Ctx) -> R<Monitoring> {
    let app = c.app.ok_or_else(denied)?;
    let monitor = &app.monitor;
    let counters = monitor.counters.lock().map_err(|_| full())?;
    let elapsed = monitor.start.elapsed();
    let requests = counters.snapshot(elapsed);
    drop(counters);
    let volume = rustix::fs::statvfs(c.root)?;
    let settings = app.stream_limits.settings();
    Ok(Monitoring {
        started_unix_nano: monitor.started_unix_nano,
        sampled_unix_nano: monitor
            .started_unix_nano
            .saturating_add(elapsed.as_nanos() as u64),
        git_in_bytes: app.limits.incoming.load(Relaxed),
        git_out_bytes: app.limits.outgoing.load(Relaxed),
        active_streams: app.stream_limits.active_streams(),
        total_bytes: volume.f_blocks.saturating_mul(volume.f_frsize),
        used_bytes: volume
            .f_blocks
            .saturating_sub(volume.f_bfree)
            .saturating_mul(volume.f_frsize),
        free_bytes: volume.f_bavail.saturating_mul(volume.f_frsize),
        verify_interval_seconds: settings.verify_interval_seconds.unwrap_or_default().into(),
        gc_interval_seconds: settings.gc_interval_seconds.unwrap_or_default().into(),
        running: app.upkeep.worker.available_permits() == 0,
        last_verify: crate::upkeep::last(c.db, false)?,
        last_gc: crate::upkeep::last(c.db, true)?,
        ..requests
    })
}

pub(crate) fn get_monitoring(c: &Ctx, _: Empty) -> R<Monitoring> {
    ensure!(c.admin, denied());
    snapshot(c)
}

impl App {
    /// 独立监听器只获取汇总文本。原始巡检报告仍需通过管理员 RPC 读取。
    pub async fn prometheus_metrics(&self) -> Result<Vec<u8>, Status> {
        use opengit_proto::metrics::{prometheus, samples};

        let permit = self
            .monitor
            .scrape
            .clone()
            .try_acquire_owned()
            .map_err(|_| full())?;
        self.execute(String::new(), true, move |c| {
            // 抓取超时或对端断开时，正在执行的数据库查询仍占用唯一名额。
            let _permit = permit;
            let mut body = prometheus(&samples(&snapshot(c)?)?)?;
            body.extend_from_slice(crate::business_metrics::business_metrics(c)?.as_bytes());
            Ok(body)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolling_percentile_and_lifetime_counters() {
        let mut counts = Counters::default();
        assert_eq!(counts.snapshot(Duration::ZERO).p95_latency_micros, 0);
        for duration in 1..=2048 {
            counts.active += 1;
            counts.complete(duration, duration % 2 == 0);
        }
        let metrics = counts.snapshot(Duration::from_secs(4));
        assert_eq!(metrics.requests_per_second, 512.0);
        assert_eq!(metrics.errors, 1024);
        assert_eq!(metrics.mean_latency_micros, 1024);
        assert_eq!(metrics.p95_latency_micros, 1997);
        assert_eq!(metrics.max_latency_micros, 2048);
    }

    #[tokio::test]
    async fn scrapes_do_not_queue_or_count_as_rpcs() {
        let tmp = tempfile::tempdir().unwrap();
        let app = App::open(tmp.path()).unwrap();
        let permit = app.monitor.scrape.try_acquire().unwrap();
        assert_eq!(
            app.prometheus_metrics().await.unwrap_err().code(),
            tonic::Code::ResourceExhausted
        );
        drop(permit);
        for _ in 0..2 {
            let body = String::from_utf8(app.prometheus_metrics().await.unwrap()).unwrap();
            assert!(body.contains("opengit_requests_total 0\n"));
            assert!(body.contains("opengit_lfs_objects 0\n"));
        }
    }
}
