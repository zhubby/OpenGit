# crates/cli/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- Cargo.toml 依赖 gRPC、动态 Protobuf、命令行解析、Git 对象读取、HTTP(S) 大文件流式传输与有界并发、历史时间转换、TLS 邮件和 Webhook 库。
- [src/](src/AGENTS.md) 将 og 子命令映射到 gRPC，在客户端同步 Git 仓库和投递通知，提供独立的 Git 与 LFS 导入进程。自建 GitLab 来源可直接使用 HTTP 或 HTTPS，其他平台仅支持 HTTPS。

[PROTOCOL]: Update this header on change, then check AGENTS.md
