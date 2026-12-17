# tests/scenarios/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- og.rs 通过客户端进程验证凭证隔离、主机绑定、克隆、双账号评审与撤权、发布和附件流。
- client.rs 验证 og 的原生 SSH、部署公钥、令牌轮换、分支策略、Git 镜像与回环通知。
- embedded.rs 验证文件模式、拒写不留对象、浅克隆、增量推送、代码读取、归档和离线回收。
- budget.rs 验证空闲内存、并发延迟和 Git 大对象传输。
- failures.rs 覆盖激活密钥冲突、降权重放、转移授权、过期检查、WAL 快照、拒绝外部数据库、恢复、检索与取消。
- native.rs 交叉验证 HTTP、SSH 与 gRPC 以及撤权、恢复与公钥失效。
- lfs.rs 用真实 Git LFS 客户端验证对象推拉、授权和配额、派生复制及恢复。
- policy.rs 验证组织默认角色、团队继承、引用规则、签名信任、部署密钥、代码所有者与 CI 合并预览。
- hosting.rs 验证升级、数据卷配对、跨仓合并、引用恢复和历史评审。
- org.rs 验证组织改名、历史 Git 地址保留和安全删除。
- relations.rs 验证 Issue 多人指派、历史兼容、子任务、依赖和跨仓撤权。
- discovery.rs 验证跨仓检索、分页、撤权、版本比较、草稿说明和发布来源。

[PROTOCOL]: Update this header on change, then check AGENTS.md
