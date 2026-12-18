# crates/cli/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 解析全局参数，创建会话并统一输出和退出码。
- auth.rs 校验和保存登录信息，支持首次激活、发出与接受邀请。
- admin.rs 管理个人与服务令牌轮换、部署公钥与轮换、用户、配额、实例审计、监控、在线备份和巡检回收。
- metrics.rs 导出 Prometheus 文本或向受信端点推送 OTLP 指标。
- api.rs 从内置描述符发出动态一元请求，拒绝输出凭证。
- repo.rs 定位仓库、转移、派生和克隆。仅同主机 opengit:// 继承环境令牌。
- mirror.rs 通过客户端 Git 导入和重试私有空仓库，批量导出、预演和周期性同步分支、标签、notes。
- project.rs 管理跨仓 Projects、看板列、迭代和 Issue/MR 卡片。
- code.rs 查询代码，维护分支、保护规则和提交，下载归档。
- search.rs 跨仓搜索代码，保存、查看和重跑个人查询，报告分页与扫描状态。
- items.rs 共用 Issue 和 MR 流程。支持多人指派、子任务、依赖、跨仓关联、快照更新、评审历史分段续读、预览、排队、退避查询、重试和多策略合并。
- delivery.rs 共用通知与指标的 HTTP 投递限制，订阅仓库事件，筛选和重投签名 Webhook 或加密邮件。
- state.rs 绑定仓库与目标，锁定任务文件，记录游标与尝试历史。
- release.rs 发布版本，分块传输和校验附件。
- account.rs 操作组织改名、删除、成员、SSH 公钥与通知。

- forum.rs 管理仓库讨论、分类、回复和答案。
- wiki.rs 读写页面、恢复修订和按快照导出 Markdown。
- snippets.rs 管理私有与仓库共享的多文件代码片段。
- history.rs 读取 GitHub 离线 JSON 并校验来源，支持通用 JSONL，分批提交并查询编号映射。

[PROTOCOL]: Update this header on change, then check AGENTS.md
