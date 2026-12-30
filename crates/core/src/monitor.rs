// [INPUT]: 管理接口和指标请求的执行时长、Git 传输计数、卷容量和持久化巡检报告
// [OUTPUT]: 管理员与 Prometheus 可读的进程计数起点、采样时间、请求延迟、吞吐、并发、错误、存储及维护状态
// [POS]: 实例内有界采样，计入鉴权失败和取消，排除后台事务与流式 RPC
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::*;
use std::{
    collections::VecDeque,
    fmt::Write as _,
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
    Ok(Monitoring {
        started_unix_nano: monitor.started_unix_nano,
        sampled_unix_nano: monitor
            .started_unix_nano
            .saturating_add(elapsed.as_nanos() as u64),
        git_in_bytes: app.limits.incoming.load(Relaxed),
        git_out_bytes: app.limits.outgoing.load(Relaxed),
        active_streams: 8 - app.streams.available_permits() as u64,
        total_bytes: volume.f_blocks.saturating_mul(volume.f_frsize),
        used_bytes: volume
            .f_blocks
            .saturating_sub(volume.f_bfree)
            .saturating_mul(volume.f_frsize),
        free_bytes: volume.f_bavail.saturating_mul(volume.f_frsize),
        verify_interval_seconds: app.upkeep.verify,
        gc_interval_seconds: app.upkeep.gc,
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
    /// Read the operational snapshot for an internal metrics scrape.
    ///
    /// The HTTP metrics endpoint is intentionally independent of the admin
    /// token used by `GetMonitoring`. It contains only aggregate process,
    /// storage and maintenance values and no repository or account details.
    pub async fn monitoring(&self) -> Result<Monitoring, Status> {
        self.execute(String::new(), true, snapshot).await
    }
}

/// Render the aggregate snapshot using the Prometheus text exposition format.
/// Names and help strings are fixed so this output cannot contain user data.
pub fn prometheus(snapshot: &Monitoring) -> String {
    let mut output = String::new();
    let mut add = |name: &str, help: &str, kind: &str, value: String| {
        let _ = writeln!(output, "# HELP opengit_{name} {help}");
        let _ = writeln!(output, "# TYPE opengit_{name} {kind}");
        let _ = writeln!(output, "opengit_{name} {value}");
    };
    let seconds = |micros: u64| micros as f64 / 1_000_000.0;
    add(
        "uptime_seconds",
        "Process uptime.",
        "gauge",
        snapshot.uptime_seconds.to_string(),
    );
    add(
        "requests_total",
        "Completed unary RPCs.",
        "counter",
        snapshot.requests.to_string(),
    );
    add(
        "errors_total",
        "Failed or cancelled unary RPCs.",
        "counter",
        snapshot.errors.to_string(),
    );
    add(
        "active_requests",
        "Unary RPCs in progress.",
        "gauge",
        snapshot.active_requests.to_string(),
    );
    add(
        "peak_requests",
        "Peak concurrent unary RPCs.",
        "gauge",
        snapshot.peak_requests.to_string(),
    );
    add(
        "requests_per_second",
        "Mean completed unary RPCs per second since startup.",
        "gauge",
        snapshot.requests_per_second.to_string(),
    );
    add(
        "request_duration_mean_seconds",
        "Mean unary RPC duration since startup.",
        "gauge",
        seconds(snapshot.mean_latency_micros).to_string(),
    );
    add(
        "request_duration_p95_seconds",
        "95th percentile duration of the last 1024 unary RPCs.",
        "gauge",
        seconds(snapshot.p95_latency_micros).to_string(),
    );
    add(
        "request_duration_max_seconds",
        "Maximum unary RPC duration since startup.",
        "gauge",
        seconds(snapshot.max_latency_micros).to_string(),
    );
    add(
        "active_streams",
        "Occupied transfer slots.",
        "gauge",
        snapshot.active_streams.to_string(),
    );
    add(
        "git_in_bytes_total",
        "Git protocol bytes received.",
        "counter",
        snapshot.git_in_bytes.to_string(),
    );
    add(
        "git_out_bytes_total",
        "Git protocol bytes sent.",
        "counter",
        snapshot.git_out_bytes.to_string(),
    );
    add(
        "volume_capacity_bytes",
        "Data volume capacity.",
        "gauge",
        snapshot.total_bytes.to_string(),
    );
    add(
        "volume_used_bytes",
        "Used space on the data volume.",
        "gauge",
        snapshot.used_bytes.to_string(),
    );
    add(
        "volume_available_bytes",
        "Space available to the service on the data volume.",
        "gauge",
        snapshot.free_bytes.to_string(),
    );
    add(
        "maintenance_running",
        "Whether a maintenance task is running.",
        "gauge",
        u64::from(snapshot.running).to_string(),
    );
    for (kind, interval, report) in [
        (
            "verify",
            snapshot.verify_interval_seconds,
            &snapshot.last_verify,
        ),
        ("gc", snapshot.gc_interval_seconds, &snapshot.last_gc),
    ] {
        add(
            &format!("{kind}_interval_seconds"),
            "Configured interval or zero when disabled.",
            "gauge",
            interval.to_string(),
        );
        if let Some(report) = report {
            add(
                &format!("{kind}_last_finished_timestamp_seconds"),
                "Unix time of the last completed run.",
                "gauge",
                report.finished.to_string(),
            );
            add(
                &format!("{kind}_last_duration_seconds"),
                "Duration of the last completed run.",
                "gauge",
                (report.elapsed_millis as f64 / 1000.0).to_string(),
            );
            add(
                &format!("{kind}_last_completed"),
                "Repositories successfully processed in the last run.",
                "gauge",
                report.completed.to_string(),
            );
            add(
                &format!("{kind}_last_failed"),
                "Repositories that failed in the last run.",
                "gauge",
                report.failed.to_string(),
            );
            add(
                &format!("{kind}_last_skipped"),
                "Repositories skipped in the last run.",
                "gauge",
                report.skipped.to_string(),
            );
        }
    }
    output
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

    #[test]
    fn prometheus_has_fixed_names_and_omits_missing_reports() {
        let text = prometheus(&Monitoring {
            requests: 3,
            requests_per_second: 1.5,
            ..Default::default()
        });
        assert!(text.contains("# TYPE opengit_requests_total counter\n"));
        assert!(text.contains("opengit_requests_per_second 1.5\n"));
        assert!(!text.contains("opengit_verify_last_"));
        assert!(!text.contains("opengit_gc_last_"));
        assert!(!text.contains("{"));
    }
}
