# tests/scenarios/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- og.rs 通过客户端进程验证凭证隔离、主机绑定、克隆、双账号评审与撤权、发布和附件流。
- client.rs 验证 og 的原生 SSH、部署公钥、令牌轮换、分支策略、Git 镜像、导入预检、快照冲突与幂等重试、项目迭代、个人查询和回环通知。
- embedded.rs 验证文件模式、拒写不留对象、浅克隆、增量推送、代码读取、归档和离线回收。
- budget.rs 验证空闲内存、并发延迟、Git 大对象传输和中断后会话回收。
- load.rs 驱动隔离 SQLite 短测或完整元数据负载，重启逐项核对工单并追查未确认写入。
- concurrency.rs 验证 SQLite 写等待与重启回读、按仓写入、授权屏障、幂等键、事件顺序和锁超时后的引用。
- metrics.rs 验证 Prometheus 文件、OTLP 传输和失败处理。
- failures.rs 覆盖激活密钥冲突、降权重放、转移授权、过期检查、WAL 快照、拒绝外部数据库、恢复、检索与取消。
- native.rs 交叉验证 HTTP、SSH 与 gRPC 以及撤权、恢复与公钥失效。
- import_grants.rs 验证仓库导入的精确引用清单与 LFS 限制、过期、撤权、重启失效、审计脱敏和无快照评审分页。
- import_transport.rs 以本机 TLS 实例模拟私有来源，验证真实导入进程、历史 LFS 补传、重启核验及独立克隆。
- lfs.rs 用真实 Git LFS 客户端验证对象推拉、授权和配额、派生复制及恢复。
- policy.rs 验证组织默认角色、团队继承、引用规则、签名信任、部署密钥、代码所有者、CI 令牌轮换与合并预览。
- hosting.rs 验证升级、迁移回滚重试、数据卷配对、跨仓合并、引用恢复和历史评审。
- user_preferences.rs 验证本人语言、双身份隔离、受限令牌拒绝、重启、整库双向恢复与单仓恢复不覆盖设置。
- passwords.rs 验证默认管理员、普通注册、账号密码限流、改密撤权、重启和备份恢复。
- org.rs 验证组织改名、历史 Git 地址保留和安全删除。
- projects.rs 验证项目和迭代权限、跨仓卡片分页、撤权与保存查询的跨引擎恢复。
- relations.rs 验证 Issue 多人指派、历史兼容、子任务、依赖和跨仓撤权。
- discovery.rs 验证跨仓检索、保存查询、索引、分页、撤权、版本比较、草稿说明和发布来源。

- forum.rs 覆盖讨论回复、采纳、通知、版本冲突和权限撤销。
- wiki.rs 覆盖修订、删除恢复、快照分页和安全导出。
- snippets.rs 覆盖多文件片段、范围隔离、版本和归档。
- history.rs 覆盖离线导入来源与父项校验、断点重试、冲突回滚、作者和编号隔离，并复查新模块跨库恢复。

- hooks.rs 验证签名投递、过滤、重投、恢复和状态绑定。
- mirrors.rs 验证预演、批量导出、模板隔离和部分失败。

- contribution.rs 验证跨仓更新、撤权、分支冲突和变基后的提交图。
- reviews.rs 核对评论的数量及字节预算分页、最新评论、逐页撤权，以及评审历史的版本分页、版本内续读和回复。
- queue.rs 验证跨仓进度、排队查询、失败退避、人工重试和权限。

- backup.rs 核对实例备份授权、拒绝覆盖、冻结后写入与撤权和跨库恢复。
- restore_repo.rs 覆盖单仓预演、恢复、权限、关联、编号与异常重试。
- upkeep.rs 验证定时任务、活跃流保护、故障隔离与持久化监控报告。

[PROTOCOL]: Update this header on change, then check AGENTS.md
