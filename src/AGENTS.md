# src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 导出客户端与服务端共用协议。
- main.rs 启动服务和离线维护入口。
- store.rs 执行事务、幂等重放鉴权与审计。
- identity.rs 邀请、组织、团队和账号凭证。
- repos.rs 仓库授权、规则与生命周期。
- git.rs 封装受限 Git 命令、引用策略与未决写入核对。
- transport.rs 为每次推送固定接收钩子，连接 gRPC 流和 Git 子进程。
- code.rs 提供代码读取、归档与提交。
- issues.rs 协作记录、评论和检索。
- merge.rs 在合并前复核评审和必需检查的签发人权限。
- releases.rs 处理标签、版本与附件流。
- activity.rs 事件订阅、通知与审计。
- maintenance.rs 备份、校验与恢复。
- rpc.rs 绑定 gRPC 接口与领域方法。
- [bin/](bin/AGENTS.md) Git 客户端入口。

[PROTOCOL]: Update this header on change, then check AGENTS.md
