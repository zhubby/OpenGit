<!--
[INPUT]: 实例管理员会话、GetMonitoring 快照、内部指标 HTTP 请求和受信 OTLP 接收器。
[OUTPUT]: Prometheus 文本采集、Core 订阅与传输合计占用及动态上限、集群 ServiceMonitor、定时运行和 OpenTelemetry 指标推送步骤。
[POS]: 服务端可选开启独立 TLS 指标监听器，运维主机仍可由 og 发起采集。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 导出运行指标

OpenGit 同时提供两种采集方式。集群内 Prometheus 应抓取独立指标 Service 上的 `GET /metrics`，无需管理员令牌。主机侧仍可使用 `og admin metrics` 读取一次 `GetMonitoring`，用于 node_exporter textfile collector 或 OTLP 推送。服务端端点在基础快照上追加导入、Webhook、合并队列和 LFS 汇总，CLI 导出保持管理员 RPC 的基础快照。所有导出只含数字和固定指标说明，省略仓库 ID、账号、报告 ID 和错误详情。

## 集群内 Prometheus

`/metrics` 由独立的 TLS 监听器提供，响应使用 Prometheus 0.0.4 文本格式。端点不接受写入，也不读取请求凭据。Helm 将它放在单独的 ClusterIP Service 上，不会添加到 Git NodePort。Helm 默认不创建指标监听器或 Prometheus Operator 资源，安装了该 Operator 的集群可在 values 中同时打开指标监听器和 ServiceMonitor。

```yaml
metrics:
  enabled: true
  port: 9090
serviceMonitor:
  enabled: true
  labels:
    release: prometheus
  tlsConfig:
    serverName: opengit.opengit.svc.cluster.local
    ca:
      secretName: opengit-web-ca
      key: ca.crt
```

ServiceMonitor 只选择同一 Release 的 OpenGit Service。`ca.secretName` 必须引用 Prometheus 服务账号可以读取的同命名空间 Secret，且应与服务端证书的签发 CA 一致。生产环境应让 TLS 证书包含 Service DNS 名，并省略 `insecureSkipVerify`。如果集群没有 Prometheus Operator，保持该开关关闭，使用现有 `og admin metrics` 方案。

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
| `opengit_active_requests`、`opengit_peak_requests` | 当前请求数和请求并发峰值 |
| `opengit_active_streams` | Core 当前占用的事件订阅和传输名额总数，默认最多 160 条（订阅 64、传输 96）。[调低限额](upkeep.md#系统配置与限流)后保留在途流，读数可能暂时超过新上限。多个浏览器标签共享的订阅只算一条，单看合计值无法判断哪一类已满 |
| `opengit_request_duration_{mean,p95,max}_seconds` | 启动以来平均、最近 1024 个请求的 P95 和启动以来最大耗时 |
| `opengit_volume_{capacity,used,available}_bytes` | 数据卷容量、已用空间和服务账号可用空间 |
| `opengit_maintenance_running` | 正在执行维护时为 1，空闲时为 0 |
| `opengit_{verify,gc}_interval_seconds` | 定期巡检或回收间隔，0 为关闭 |
| `opengit_{verify,gc}_last_finished_timestamp_seconds`、`opengit_{verify,gc}_last_duration_seconds` | 最近一轮结束的 Unix 时间和耗时 |
| `opengit_{verify,gc}_last_{completed,failed,skipped}` | 最近一轮成功、失败和跳过的仓库数 |
| `opengit_import_tasks{state}`、`opengit_webhook_deliveries{state}`、`opengit_merge_queue_entries{state}` | 导入任务、Webhook 投递和合并队列的固定状态计数 |
| `opengit_lfs_objects`、`opengit_lfs_storage_bytes` | Git LFS 登记对象数和跨仓逻辑字节数 |

四个以 `_total` 结尾的计数器随服务重启清零，在 OTLP 中为累计单调 Sum。其余均为 Gauge。维护报告不存在时不输出对应的 `last` 指标。单仓维护也会更新最近报告。要核对任务范围和错误原因，执行 `og admin monitor --json`，详见[巡检与监控](upkeep.md)。
