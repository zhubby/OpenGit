# deploy/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- compose.yaml 启动带 TLS、健康检查与共享数据目录的 SQLite 单实例，可指定宿主机目录和维护间隔。
- compose.backup.yaml 挂载独立的现有宿主机目录，启用在线备份。
- compose.init.yaml 首次启动时额外挂载激活密钥。
- init-local.sh 在新目录生成仅供本地验证的证书和激活密钥。
- [helm/](helm/AGENTS.md) 提供 Kubernetes 单实例部署。
- compose.postgres.yaml 为正式部署挂载外部 PostgreSQL 连接和数据库 CA。

[PROTOCOL]: Update this header on change, then check AGENTS.md
