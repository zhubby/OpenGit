# deploy/helm/opengit/templates/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- service.yaml 定义稳定网络身份和客户端 TCP 入口，可为 NodePort 指定固定的 gRPC、HTTPS 与 SSH 节点端口。
- metrics-service.yaml 在开启时提供仅集群内的 Prometheus 指标 Service。
- prometheusrule.yaml 可选生成本次发布的抓取、容量、请求、维护与业务队列告警。
- grafana-dashboard.yaml 读取图表 JSON，按命名空间与发布名生成可由 Grafana sidecar 加载的 ConfigMap。
- statefulset.yaml 固定单副本，挂载应用卷与服务密钥，校验维护间隔与可选的独立备份卷。仅 PostgreSQL 模式挂载数据库 Secret，并可开启独立指标监听器。

[PROTOCOL]: Update this header on change, then check AGENTS.md
