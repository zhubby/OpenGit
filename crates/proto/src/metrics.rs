// [INPUT]: 实例 Monitoring 快照
// [OUTPUT]: 供 OTLP 使用的数值和单位，以及 Prometheus 文本，活跃流合计订阅和传输占用
// [POS]: 服务与 og 共享基础指标白名单，排除维护报告中的仓库、发起人和诊断信息
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::api::Monitoring;
use anyhow::{Result, ensure};
use std::io::Write;

pub struct Metric {
    pub name: String,
    pub help: &'static str,
    pub unit: &'static str,
    pub value: serde_json::Number,
}

impl Metric {
    pub fn counter(&self) -> bool {
        self.name.ends_with("_total")
    }
}

pub fn samples(s: &Monitoring) -> Result<Vec<Metric>> {
    ensure!(s.requests_per_second.is_finite(), "服务端吞吐值无效");
    let mut metrics = Vec::new();
    let mut add = |name: &str, help, unit, value| {
        metrics.push(Metric {
            name: format!("opengit_{name}"),
            help,
            unit,
            value,
        });
    };
    let seconds = |micros: u64| serde_json::Number::from_f64(micros as f64 / 1e6).unwrap();
    add(
        "uptime_seconds",
        "Process uptime.",
        "s",
        s.uptime_seconds.into(),
    );
    add(
        "requests_total",
        "Completed unary RPCs.",
        "1",
        s.requests.into(),
    );
    add(
        "errors_total",
        "Failed or cancelled unary RPCs.",
        "1",
        s.errors.into(),
    );
    add(
        "active_requests",
        "Unary RPCs in progress.",
        "1",
        s.active_requests.into(),
    );
    add(
        "peak_requests",
        "Peak concurrent unary RPCs.",
        "1",
        s.peak_requests.into(),
    );
    add(
        "requests_per_second",
        "Mean completed unary RPCs per second since startup.",
        "1/s",
        serde_json::Number::from_f64(s.requests_per_second).unwrap(),
    );
    add(
        "request_duration_mean_seconds",
        "Mean unary RPC duration since startup.",
        "s",
        seconds(s.mean_latency_micros),
    );
    add(
        "request_duration_p95_seconds",
        "95th percentile duration of the last 1024 unary RPCs.",
        "s",
        seconds(s.p95_latency_micros),
    );
    add(
        "request_duration_max_seconds",
        "Maximum unary RPC duration since startup.",
        "s",
        seconds(s.max_latency_micros),
    );
    add(
        "active_streams",
        "Total occupied event subscription and transfer slots.",
        "1",
        s.active_streams.into(),
    );
    add(
        "git_in_bytes_total",
        "Git protocol bytes received.",
        "By",
        s.git_in_bytes.into(),
    );
    add(
        "git_out_bytes_total",
        "Git protocol bytes sent.",
        "By",
        s.git_out_bytes.into(),
    );
    add(
        "volume_capacity_bytes",
        "Data volume capacity.",
        "By",
        s.total_bytes.into(),
    );
    add(
        "volume_used_bytes",
        "Used space on the data volume.",
        "By",
        s.used_bytes.into(),
    );
    add(
        "volume_available_bytes",
        "Space available to the service on the data volume.",
        "By",
        s.free_bytes.into(),
    );
    add(
        "maintenance_running",
        "Whether a maintenance task is running.",
        "1",
        u64::from(s.running).into(),
    );
    for (kind, interval, report) in [
        ("verify", s.verify_interval_seconds, &s.last_verify),
        ("gc", s.gc_interval_seconds, &s.last_gc),
    ] {
        add(
            &format!("{kind}_interval_seconds"),
            "Configured interval or zero when disabled.",
            "s",
            interval.into(),
        );
        if let Some(r) = report {
            add(
                &format!("{kind}_last_finished_timestamp_seconds"),
                "Unix time of the last completed run.",
                "s",
                r.finished.into(),
            );
            add(
                &format!("{kind}_last_duration_seconds"),
                "Duration of the last completed run.",
                "s",
                serde_json::Number::from_f64(r.elapsed_millis as f64 / 1000.0).unwrap(),
            );
            add(
                &format!("{kind}_last_completed"),
                "Repositories successfully processed in the last run.",
                "1",
                r.completed.into(),
            );
            add(
                &format!("{kind}_last_failed"),
                "Repositories that failed in the last run.",
                "1",
                r.failed.into(),
            );
            add(
                &format!("{kind}_last_skipped"),
                "Repositories skipped in the last run.",
                "1",
                r.skipped.into(),
            );
        }
    }
    Ok(metrics)
}

pub fn prometheus(metrics: &[Metric]) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    for m in metrics {
        let kind = if m.counter() { "counter" } else { "gauge" };
        writeln!(data, "# HELP {} {}", m.name, m.help)?;
        writeln!(data, "# TYPE {} {kind}", m.name)?;
        writeln!(data, "{} {}", m.name, m.value)?;
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prometheus_has_fixed_names_and_omits_missing_reports() {
        let values = samples(&Monitoring {
            requests: 3,
            requests_per_second: 1.5,
            ..Default::default()
        })
        .unwrap();
        let text = String::from_utf8(prometheus(&values).unwrap()).unwrap();
        assert!(text.contains("# TYPE opengit_requests_total counter\n"));
        assert!(text.contains("opengit_requests_per_second 1.5\n"));
        assert!(!text.contains("opengit_verify_last_"));
        assert!(!text.contains("opengit_gc_last_"));
        assert!(!text.contains("{"));
    }
}
