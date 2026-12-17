# tests/scenarios/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- og.rs 通过客户端进程验证凭证隔离、主机绑定、克隆、双账号评审与撤权、发布和附件流。
- embedded.rs 验证文件模式、拒写不留对象、浅克隆、增量推送、代码读取、归档和离线回收。
- budget.rs 验证空闲内存、并发延迟和 Git 大对象传输。
- failures.rs 覆盖激活密钥冲突、降权重放、转移授权、过期检查、WAL 快照、拒绝外部数据库、恢复、检索与取消。
- native.rs 交叉验证 HTTP、SSH 与 gRPC 以及撤权、恢复与公钥失效。

[PROTOCOL]: Update this header on change, then check AGENTS.md
