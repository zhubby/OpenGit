# deploy/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- compose.yaml 启动带 TLS、健康检查和命名卷的单实例。
- compose.init.yaml 首次启动时额外挂载激活密钥。
- init-local.sh 在新目录生成仅供本地验证的证书和激活密钥。
- [helm/](helm/AGENTS.md) 提供 Kubernetes 单实例部署。

[PROTOCOL]: Update this header on change, then check AGENTS.md
