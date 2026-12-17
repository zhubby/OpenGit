# crates/cli/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 解析全局参数，创建会话并统一输出和退出码。
- auth.rs 校验和保存登录信息，支持首次激活、发出与接受邀请。
- admin.rs 管理令牌、部署公钥、用户、配额和实例审计。
- api.rs 从内置描述符发出动态一元请求，拒绝输出凭证。
- repo.rs 定位仓库、转移、派生和克隆。仅同主机 opengit:// 继承环境令牌。
- mirror.rs 通过客户端 Git 导入、导出和周期性同步分支、标签、notes。
- code.rs 查询代码，维护分支、保护规则和提交，下载归档。
- items.rs 共用 Issue 和 MR 流程。支持多人指派、子任务、依赖、跨仓关联、评审、预览、排队和多策略合并。
- delivery.rs 订阅仓库事件，投递签名 Webhook 或加密邮件。
- state.rs 绑定仓库与目标，锁定任务文件，记录游标与尝试历史。
- release.rs 发布版本，分块传输和校验附件。
- account.rs 操作组织改名、删除、成员、SSH 公钥与通知。

[PROTOCOL]: Update this header on change, then check AGENTS.md
