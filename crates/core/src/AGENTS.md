# crates/core/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 导出服务配置、应用和三种协议共用的受限 Git 入口。
- schema.sql 定义 OpenGit 的单份初始数据库结构。
- store.rs 读取环境或文件激活密钥，校验数据库格式，执行事务、幂等重放鉴权与审计。
- identity.rs 邀请、组织、团队和账号凭证。
- repos.rs 仓库授权、规则与生命周期。
- git.rs 执行引用策略、隔离包提升与未决写入核对。
- transport.rs 为三个入口共用嵌入式 Git 会话、流量控制和撤权复核。
- code.rs 提供代码读取与归档。文件提交先检查分支保护。
- issues.rs 协作记录、评论和检索。
- merge.rs 在合并前复核评审和必需检查的签发人权限。
- releases.rs 区分标签缺失和读取错误，发布版本并传输附件流。
- activity.rs 事件订阅、通知与审计。
- maintenance.rs 在实例锁内通过 SQLite 快照备份，执行校验、回收、恢复和凭证重置。
- rpc.rs 绑定 gRPC 接口与领域方法。
- keys.rs 注册、列出和撤销用户 SSH 公钥。

[PROTOCOL]: Update this header on change, then check AGENTS.md
