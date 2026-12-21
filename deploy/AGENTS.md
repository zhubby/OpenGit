# deploy/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- cluster.sh 默认回读已确认的 codehub-release/opengit 环境，显式 `--deploy` 才部署。cluster-opengit.yaml 与 cluster-web.yaml 固定集群镜像摘要、持久化和 NodePort。支持通过 Web Chart 启用独立导入进程。当前固定格式 14、兼容评论分页的协作后端及真实仓库、Issue、MR/Review、组织权限和 Release 下载 Web，保留双语、异步 Fusion Pixel 与 Admin 门禁。
- compose.import.yaml 启用 Web、私有套接字和独立 Git 导入进程，凭证库只挂载到 Web。
- compose.yaml 启动带 TLS、健康检查与共享数据目录的 SQLite 单实例，可指定宿主机目录和维护间隔。
- compose.backup.yaml 挂载独立的现有宿主机目录，启用在线备份。
- compose.init.yaml 首次启动时额外挂载激活密钥。
- init-local.sh 在新目录生成仅供本地验证的证书和激活密钥。
- verify-opengit-web.sh 默认只渲染并检查 Web Helm Chart，显式 `--live` 才回读已安装的单副本和探针。
- test-verify-opengit-web.sh 使用命令替身验证验收脚本的上下文边界与清理，不连接集群。
- cluster-p05.sh 运行 P0.5 探针、慢读 SSE 与恢复验收，test-cluster-p05.sh 使用命令替身回归其 context、清理和失败边界，不连接集群。
- [helm/](helm/AGENTS.md) 提供 Kubernetes 单实例部署。
- compose.postgres.yaml 为正式部署挂载外部 PostgreSQL 连接和数据库 CA。

[PROTOCOL]: Update this header on change, then check AGENTS.md
