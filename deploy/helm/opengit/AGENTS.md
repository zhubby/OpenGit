# deploy/helm/opengit/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- .helmignore 排除目录地图，防止被渲染为资源。
- Chart.yaml 声明 Chart 和应用版本。
- values.yaml 设定镜像、数据库模式、Secret、Service 与可选固定 NodePort、资源、应用卷、独立备份卷、维护间隔、ServiceMonitor、PrometheusRule 和 Grafana 仪表盘。
- [grafana-dashboard.json](grafana-dashboard.json) 展示请求并发、事件订阅与传输的合计占用及实例指标。
- [templates/](templates/AGENTS.md) 渲染工作负载、客户端网络入口和可选的内部指标 Service。

[PROTOCOL]: Update this header on change, then check AGENTS.md
