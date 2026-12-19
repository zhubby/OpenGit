# deploy/helm/opengit/templates/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- service.yaml 定义稳定网络身份和客户端 TCP 入口，可为 NodePort 指定固定的 gRPC、HTTPS 与 SSH 节点端口。
- statefulset.yaml 固定单副本，挂载应用卷与服务密钥，校验维护间隔与可选的独立备份卷。仅 PostgreSQL 模式挂载数据库 Secret。

[PROTOCOL]: Update this header on change, then check AGENTS.md
