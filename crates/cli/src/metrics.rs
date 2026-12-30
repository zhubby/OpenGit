// [INPUT]: 管理员会话、一次 GetMonitoring 快照及可选的文件或 OTLP 接收地址
// [OUTPUT]: Prometheus 文本或 OTLP/HTTP JSON 指标和投递结果
// [POS]: 在 og 进程导出共享快照的固定数值字段，共用受限投递客户端，不转发 gRPC 凭证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;
use opengit_proto::metrics::{Metric, prometheus, samples};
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
