# crates/git-protocol/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 解析 pkt-line、公告引用、接收推送并报告状态，限制导入推送必须启用 atomic。
- fetch.rs 协商公共提交和浅历史边界，分块发送 Pack。
- v2.rs 处理 ls-refs、仅核验引用模式与客户端结束包、浅拉取、对象过滤和延迟取回。

[PROTOCOL]: Update this header on change, then check AGENTS.md
