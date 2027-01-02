# crates/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [cli/](cli/AGENTS.md) 实现 og 客户端命令、终端输出与独立导入进程。
- [git/](git/AGENTS.md) 实现裸仓库操作与代码读取。
- [git-storage/](git-storage/AGENTS.md) 按 Git 模式区分子模块指针与本仓对象，校验、隔离和压缩对象。
- [git-protocol/](git-protocol/AGENTS.md) 实现 Git 服务端协议。
- [proto/](proto/AGENTS.md) 提供 Protobuf 协议与描述符。
- [core/](core/AGENTS.md) 提供事务、权限、Git 会话、服务端 Webhook、邮件通知与协作服务。
- [http/](http/AGENTS.md) 提供 Git Smart HTTP 与 HTTPS 入口。
- [ssh/](ssh/AGENTS.md) 提供 SSH 公钥验证与 Git 命令入口。
- [remote/](remote/AGENTS.md) 提供 Git remote helper 与 gRPC 双向流客户端。

[PROTOCOL]: Update this header on change, then check AGENTS.md
