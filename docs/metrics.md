<!--
[INPUT]: 实例管理员会话、GetMonitoring 快照和本机文件或受信 OTLP 接收器。
[OUTPUT]: Prometheus 文本采集、定时运行和 OpenTelemetry 指标推送步骤。
[POS]: 由运维主机上的 og 发起，服务端只提供现有 gRPC 管理接口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 导出运行指标

在可信运维主机上先用完整的实例管理员个人令牌登录。每次执行 `og admin metrics` 读取一次 `GetMonitoring`。服务端无需再监听 HTTP 端口。令牌只用于 OpenGit 的 gRPC 请求。导出只含数字、固定指标说明和可选的 OTLP 实例别名，省略仓库 ID、账号、报告 ID 和错误详情。

## Prometheus

默认把 Prometheus 文本写到标准输出，也可以交给 node_exporter 的 textfile collector。目录需事先建立，只有受信账号可写。

```sh
og admin metrics
og admin metrics --output /var/lib/node_exporter/textfile_collector/opengit.prom
promtool check metrics < /var/lib/node_exporter/textfile_collector/opengit.prom
```

`--output` 在同一目录创建私有临时文件，完整写入并同步后原子替换目标。目标必须是普通文件或不存在，符号链接会被拒绝。输出文件权限为 0600。采集进程需能读取该文件，另请保护登录目录，避免其他进程接触管理员令牌。多个实例应分别采集到独立的抓取目标，以免同名序列发生冲突。

若用 cron 每分钟采集一次，先为执行账号设置独立的 `OPENGIT_CONFIG_DIR` 并完成登录。下面的路径需与本机安装和登录目录一致。

```cron
* * * * * OPENGIT_CONFIG_DIR=/var/lib/og-metrics/config /usr/local/bin/og admin metrics --output /var/lib/node_exporter/textfile_collector/opengit.prom
```

采集失败会以非零状态退出。鉴权或临时文件写入失败时保留上次结果，监控系统应同时检查文件更新时间和定时任务状态。

## OpenTelemetry

`--otlp-endpoint` 指定完整的 OTLP/HTTP JSON 指标地址，与 `--output` 互斥。以下示例分别推送到本机和带私有 CA 的接收器。

```sh
og admin metrics --otlp-endpoint http://127.0.0.1:4318/v1/metrics --instance forge-east
og admin metrics --otlp-endpoint https://collector.example.com/v1/metrics \
  --otlp-ca /etc/og/collector-ca.pem --instance forge-east
```

只允许回环 IP 使用 HTTP。禁用代理和重定向，URL 不得带账号、密码、查询或片段。请勿把凭据放在 URL 路径或实例别名中。接收器需要额外认证时，可先送到同机受信 Collector，由它统一鉴权转发。全局 `--ca` 只用于 OpenGit 连接。

资源属性 `service.name` 固定为 `opengit`。多个实例向同一接收器写入时，分别指定稳定且唯一的 `--instance`，对应 `service.instance.id`。别名长 1 到 128 字节，可用英文字母、数字、连字符、下划线和点。每个实例只安排一个推送任务，按采集周期重复执行。

每次调用最多等待接收器 20 秒，单次发出一份请求。接收器应以 HTTP 200 返回 OTLP JSON 确认，例如 `{}`。非 200、重定向、响应超出 64 KiB、JSON 无效或部分拒收都会返回非零状态，无自动重试。接收器只返回警告时会提示查看接收器日志。OTLP 需要 1.7 或更新版本服务提供计数起点和采样时间。旧版服务仍可配合新版 og 导出 Prometheus 文本。

## 指标口径

| 名称 | 作用 |
| --- | --- |
| `opengit_requests_total`、`opengit_errors_total` | 已结束的一元管理请求数及失败数，含鉴权失败和取消 |
| `opengit_git_in_bytes_total`、`opengit_git_out_bytes_total` | Git 协议收发字节数 |
| `opengit_uptime_seconds`、`opengit_requests_per_second` | 运行时长和启动以来的平均每秒请求数 |
| `opengit_active_requests`、`opengit_peak_requests`、`opengit_active_streams` | 当前请求数、请求并发峰值和占用的传输名额 |
| `opengit_request_duration_{mean,p95,max}_seconds` | 启动以来平均、最近 1024 个请求的 P95 和启动以来最大耗时 |
| `opengit_volume_{capacity,used,available}_bytes` | 数据卷容量、已用空间和服务账号可用空间 |
| `opengit_maintenance_running` | 正在执行维护时为 1，空闲时为 0 |
| `opengit_{verify,gc}_interval_seconds` | 定期巡检或回收间隔，0 为关闭 |
| `opengit_{verify,gc}_last_finished_timestamp_seconds`、`opengit_{verify,gc}_last_duration_seconds` | 最近一轮结束的 Unix 时间和耗时 |
| `opengit_{verify,gc}_last_{completed,failed,skipped}` | 最近一轮成功、失败和跳过的仓库数 |

四个以 `_total` 结尾的计数器随服务重启清零，在 OTLP 中为累计单调 Sum。其余均为 Gauge。维护报告不存在时不输出对应的 `last` 指标。单仓维护也会更新最近报告。要核对任务范围和错误原因，执行 `og admin monitor --json`，详见[巡检与监控](upkeep.md)。
