# packaging/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- Containerfile 使用预编译产物创建无 Git 的非特权容器。
- bundle.sh 汇总 OpenGit 服务、og、Git 适配器、协议、描述符、部署模板和离线使用说明。
- check-deploy.sh 验证 Compose 首次激活、卸载密钥、数据卷和 Helm 渲染。
- smoke.sh 验证无 Git 依赖、平台、三端口非特权启动、og 健康查询、SIGTERM 与停服校验。

[PROTOCOL]: Update this header on change, then check AGENTS.md
