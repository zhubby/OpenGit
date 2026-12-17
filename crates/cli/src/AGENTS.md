# crates/cli/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 解析全局参数，创建会话并统一输出和退出码。
- auth.rs 校验和保存登录信息，支持首次激活、发出与接受邀请。
- repo.rs 推断仓库时移除环境密钥。克隆仅传递当前主机的环境令牌。
- items.rs 共用 Issue 和 MR 流程。评审和合并绑定提交。
- release.rs 发布版本，分块传输和校验附件。
- account.rs 操作组织成员、SSH 公钥与通知。

[PROTOCOL]: Update this header on change, then check AGENTS.md
