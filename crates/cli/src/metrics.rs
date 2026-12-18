// [INPUT]: 管理员会话、一次 GetMonitoring 快照及可选的文件或 OTLP 接收地址
// [OUTPUT]: Prometheus 文本或 OTLP/HTTP JSON 指标和投递结果
// [POS]: 仅在 og 进程导出固定数值字段，共用受限投递客户端，不转发 gRPC 凭证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use serde_json::Value;
use std::{fs, path::Path};

#[derive(Args)]
pub(super) struct Export {
    /// 原子替换 Prometheus 文本文件，默认写到标准输出
    #[arg(long, short = 'o', conflicts_with = "otlp_endpoint")]
    output: Option<PathBuf>,
    /// 将 OTLP/HTTP JSON 推送到完整指标地址，例如 http://127.0.0.1:4318/v1/metrics
    #[arg(long, value_name = "URL")]
    otlp_endpoint: Option<String>,
    /// 仅用于 OTLP 接收端的私有 PEM CA
    #[arg(long, requires = "otlp_endpoint")]
    otlp_ca: Option<PathBuf>,
    /// OTLP 资源属性 service.instance.id，建议使用不含敏感信息的稳定别名
    #[arg(long, requires = "otlp_endpoint")]
    instance: Option<String>,
}

struct Metric {
    name: String,
    help: &'static str,
    unit: &'static str,
    value: serde_json::Number,
}

impl Metric {
    fn counter(&self) -> bool {
        self.name.ends_with("_total")
    }
}

fn samples(s: &Monitoring) -> Result<Vec<Metric>> {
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
        "Occupied transfer slots.",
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

fn prometheus(metrics: &[Metric]) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    for m in metrics {
        let kind = if m.counter() { "counter" } else { "gauge" };
        writeln!(data, "# HELP {} {}", m.name, m.help)?;
        writeln!(data, "# TYPE {} {kind}", m.name)?;
        writeln!(data, "{} {}", m.name, m.value)?;
    }
    Ok(data)
}

fn replace(path: &Path, data: &[u8]) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => ensure!(meta.is_file(), "指标输出目标必须是普通文件"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    fs::File::open(parent)?.sync_all()?;
    Ok(())
}

fn otlp(s: &Monitoring, metrics: &[Metric], instance: Option<&str>) -> Result<Value> {
    ensure!(
        s.started_unix_nano > 0 && s.sampled_unix_nano >= s.started_unix_nano,
        "OTLP 需要支持计数起点及采样时间的 OpenGit 服务，请升级至 1.7 或更新版本"
    );
    let mut attributes = vec![json!({"key": "service.name", "value": {"stringValue": "opengit"}})];
    if let Some(id) = instance {
        ensure!(
            (1..=128).contains(&id.len())
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)),
            "实例别名仅允许 1 至 128 个字母、数字、点、下划线或连字符"
        );
        attributes.push(json!({"key": "service.instance.id", "value": {"stringValue": id}}));
    }
    let mut out = Vec::new();
    for m in metrics {
        let mut point = json!({"timeUnixNano": s.sampled_unix_nano.to_string()});
        if let Some(v) = m.value.as_i64() {
            point["asInt"] = json!(v.to_string());
        } else {
            point["asDouble"] = json!(m.value.as_f64());
        }
        let mut metric = json!({"name": m.name,"description": m.help, "unit": m.unit});
        if m.counter() {
            point["startTimeUnixNano"] = json!(s.started_unix_nano.to_string());
            metric["sum"] =
                json!({"aggregationTemporality": 2, "isMonotonic": true, "dataPoints": [point]});
        } else {
            metric["gauge"] = json!({"dataPoints": [point]});
        }
        out.push(metric);
    }
    Ok(json!({"resourceMetrics": [{
        "resource": {"attributes": attributes},
        "scopeMetrics": [{"scope": {"name": "og", "version": env!("CARGO_PKG_VERSION")}, "metrics": out}]
    }]}))
}

fn confirm(body: &[u8]) -> Result<()> {
    let response: Value = serde_json::from_slice(body).context("OTLP 响应不是有效的 JSON")?;
    let fields = response.as_object().context("OTLP 响应必须为对象")?;
    ensure!(
        fields.keys().all(|key| key == "partialSuccess"),
        "OTLP 响应包含意外字段"
    );
    if let Some(partial) = fields.get("partialSuccess") {
        let partial = partial.as_object().context("OTLP partialSuccess 无效")?;
        if let Some(count) = partial.get("rejectedDataPoints") {
            let n = count
                .as_u64()
                .or_else(|| count.as_str()?.parse().ok())
                .context("OTLP 拒收数量无效")?;
            ensure!(n == 0, "OTLP 接收器拒收了 {n} 个数据点");
        }
        if partial
            .get("errorMessage")
            .is_some_and(|v| v.as_str() != Some(""))
        {
            eprintln!("og: OTLP 接收器返回警告，请查看接收器日志");
        }
    }
    Ok(())
}

async fn send(url: &str, ca: Option<&Path>, body: Value) -> Result<()> {
    let endpoint = delivery::endpoint(url)?;
    ensure!(
        ca.is_none() || endpoint.scheme() == "https",
        "明文地址不能使用 OTLP CA"
    );
    let mut response = delivery::http_client(ca)?
        .post(endpoint)
        .header("Content-Type", "application/json")
        .body(serde_json::to_vec(&body)?)
        .send()
        .await
        .map_err(|e| e.without_url())
        .context("OTLP 连接失败")?;
    ensure!(
        response.status().as_u16() == 200,
        "OTLP 返回 HTTP {}",
        response.status().as_u16()
    );
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url())? {
        ensure!(
            data.len() + chunk.len() <= 64 * 1024,
            "OTLP 响应超出 64 KiB"
        );
        data.extend_from_slice(&chunk);
    }
    confirm(&data)
}

pub(super) async fn run(cx: &mut Client, args: Export) -> Result<()> {
    ensure!(
        !cx.options.json,
        "查看原始 JSON 请执行 og admin monitor --json"
    );
    ensure!(cx.options.repo.is_none(), "指标按实例提供，不能指定仓库");
    let snapshot = rpc!(cx, get_monitoring, Empty {});
    let metrics = samples(&snapshot)?;
    if let Some(url) = args.otlp_endpoint {
        let payload = otlp(&snapshot, &metrics, args.instance.as_deref())?;
        return send(&url, args.otlp_ca.as_deref(), payload).await;
    }
    let data = prometheus(&metrics)?;
    match args.output {
        Some(path) => replace(&path, &data),
        None => Ok(io::stdout().lock().write_all(&data)?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_server_and_numeric_boundaries() {
        let mut s = Monitoring {
            requests: u64::MAX,
            mean_latency_micros: 1_250_000,
            ..Default::default()
        };
        let metrics = samples(&s).unwrap();
        let text = String::from_utf8(prometheus(&metrics).unwrap()).unwrap();
        assert!(text.contains("opengit_request_duration_mean_seconds 1.25\n"));
        assert!(text.contains("opengit_requests_total 18446744073709551615\n"));
        assert!(otlp(&s, &metrics, None).is_err());
        s.started_unix_nano = 1;
        s.sampled_unix_nano = 2;
        let payload = otlp(&s, &metrics, None).unwrap();
        let records = payload["resourceMetrics"][0]["scopeMetrics"][0]["metrics"]
            .as_array()
            .unwrap();
        let counter = records
            .iter()
            .find(|m| m["name"] == "opengit_requests_total")
            .unwrap();
        assert!(
            counter["sum"]["dataPoints"][0]["asDouble"]
                .as_f64()
                .unwrap()
                > 0.0
        );
        s.requests_per_second = f64::NAN;
        assert!(samples(&s).is_err());
    }

    #[test]
    fn otlp_acknowledgements() {
        for ack in [
            r#"{}"#,
            r#"{"partialSuccess":{}}"#,
            r#"{"partialSuccess":{"rejectedDataPoints":"0","errorMessage":"warning"}}"#,
        ] {
            assert!(confirm(ack.as_bytes()).is_ok());
        }
        for ack in [
            "",
            "[]",
            r#"{"error":"failed"}"#,
            r#"{"partialSuccess":{"rejectedDataPoints":4}}"#,
            r#"{"partialSuccess":{"rejectedDataPoints":"invalid"}}"#,
        ] {
            assert!(confirm(ack.as_bytes()).is_err());
        }
    }
}
