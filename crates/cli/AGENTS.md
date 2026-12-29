# crates/cli/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- Cargo.toml 依赖 gRPC、动态 Protobuf、命令行解析、Git 对象读取、HTTP(S) 大文件传输、历史时间转换、TLS 邮件和 Webhook 库。
- [src/](src/AGENTS.md) 将 og 子命令映射到 gRPC，在客户端同步 Git 仓库和投递通知，提供独立的 Git 与 LFS 导入进程。导入来源默认使用 HTTPS，管理员可单独登记使用 HTTP 的自建 GitLab。

[PROTOCOL]: Update this header on change, then check AGENTS.md
