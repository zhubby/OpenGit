# packaging/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- Containerfile 使用预编译产物创建无 Git 的非特权容器。
- bundle.sh 汇总 OpenGit 服务、og、Git 适配器、展开的单文件协议、描述符、部署模板和离线使用说明。
- check-deploy.sh 验证两种模式的 Compose 和 Helm 配置及独立备份卷，验证缺失宿主目录会被拒绝，实测 SQLite 激活、重建与迁移。提供第二个本地 PostgreSQL 镜像参数时同时实测数据库 TLS 和卷配对。
- smoke.sh 验证无 Git 依赖、平台、三端口非特权启动、og 健康查询、SIGTERM 与停服校验。
- check-postgres.sh 使用隔离 PostgreSQL 实例验证合并队列、CI 令牌轮换、在线备份、单仓恢复、巡检与回收、真实客户端、评审历史、变基合并、密钥轮换、镜像和 Webhook、导入重试、项目迭代、个人查询、讨论、Wiki、片段、历史导入和跨引擎恢复。

[PROTOCOL]: Update this header on change, then check AGENTS.md
