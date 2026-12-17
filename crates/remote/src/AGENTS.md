# crates/remote/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- client.rs 为 og 与 Git 适配器共用 TLS、主机绑定、登录文件与子进程凭证隔离。
- lib.rs 按远端协议选择凭证和 gRPC 路径，兼容已发布的适配器。

[PROTOCOL]: Update this header on change, then check AGENTS.md
