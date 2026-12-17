# crates/remote/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- client.rs 为 og 与 Git 适配器共用 TLS、主机绑定、登录文件与子进程登录及数据库凭证隔离。
- lib.rs 仅接受 opengit:// 地址。通过 OpenGit.Git 转发双向数据流。

[PROTOCOL]: Update this header on change, then check AGENTS.md
