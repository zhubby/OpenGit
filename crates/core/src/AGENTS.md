# crates/core/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 导出服务配置、应用和三种协议共用的受限 Git 入口。
- background_tasks.rs 通过 Apalis 统一注册实例级的合并队列、Webhook、邮件投递和已启用的定时维护。Apalis 负责 worker 生命周期，领域模块保留事务、租约和业务重试。内置平台任务控制与索引重建使用独立事务，读取 Git 时持有仓库访问租约。每个 worker 独立退避重启，随服务任务集关闭。
- scheduler.rs 提供 Apalis worker 入口和统一停止包装。Apalis 的内存 backend 只承载 worker 生命周期，持久任务状态仍在领域表中。
- platform_task_policy.rs 集中注册任务类型的并发、租约、重试退避和提交权限策略。platform_tasks.sql、platform_tasks_lease.sql、platform_tasks.rs 追加平台任务控制面，platform_tasks_tests.rs 覆盖策略和租约回归。控制面提供账号隔离、幂等、领取、租约 fencing、续租、完成、失败、取消和重试。实际任务 handler 逐类迁入 Rust。
- schema.sql、postgres.sql 分别保存 SQLite 和 PostgreSQL 基线。
- database.rs 统一参数绑定、事务、PostgreSQL 的 TLS 连接和按仓锁，平台任务领取使用独立事务锁。
- migrations.rs、002.sql 顺序升级、回填和检查历史摘要。
- snapshot.rs 在两种数据库之间传输便携快照，并按仓复制协作记录。
- collaboration.sql、collaboration.rs 实现派生、同步、跨仓快照发布与引用回收。
- store.rs 读取环境或文件激活密钥，校验数据库格式，执行 SQLite 写入排队、按仓和全局事务、幂等重放鉴权与审计排序。
- security.rs 校验操作权限、令牌范围、请求限额与可用磁盘空间，读取含导入任务 ID 的访问审计。
- webhooks.sql、webhooks.rs 追加格式 15，管理仓库订阅、签名密钥加密与同事务入队。path_rules.sql 追加格式 16，path_rules_effect.sql 追加格式 17，管理仓库路径级 allow/deny 和显式拒绝优先级。platform_tasks.sql、platform_tasks_lease.sql 和 platform_tasks_schedule.sql 追加格式 18 至 20，保存平台任务、租约和退避时间。webhook_target.rs 校验出站目标和 TLS，webhook_delivery.rs 执行签名发送、持久重试与结果保留。
- user_preferences.sql、user_preferences.rs 追加格式 14，只允许完整个人身份读取和保存本人的 auto、简体中文或英语选择，整库恢复保留，单仓恢复不覆盖。
- passwords.sql、passwords.rs 追加格式 13，保存带盐密码摘要、普通注册、密码登录、本人改密与一次性初始管理员，保持已有同名身份。
- account_mail.sql 追加格式 21，保存头像、个人通知设置、SMTP 配置与邮件队列。org_notifications.sql 追加格式 22，保存组织级邮件通知开关。mail.rs 校验邮箱并管理系统配置，mail_delivery.rs 通过 lettre 在事务外发送，mail_tests.rs 验证权限、限频与回环投递。instance_secrets.rs 用独立的卷内密钥保护 SMTP 与 Webhook 凭据。
- personal_profile.sql 追加格式 23，personal_profile.rs 提供公开个人资料、置顶仓库和主页布局白名单契约。三个只读接口不写入默认记录。资料与置顶更新只允许本人并使用版本号检测多设备冲突，公开资料和仓库摘要按当前会话重新过滤。
- home_stats.rs 提供 P2-2 主页统计聚合，按可见默认分支计算贡献趋势、语言分布和开放工作项，使用可见性版本缓存并显式标记采样或截断。
- identity.rs 随机头像与批量读取、实例能力与指纹、受限令牌的身份自查、邀请、组织、团队、账号凭证与 CI 令牌轮换时的规则切换。
- org.rs 组织详情与像素头像、组织通知设置、组织改名、历史 Git 路径保留与安全删除。
- teams.rs 管理组织默认角色与团队继承，供仓库、引用和代码所有者授权共用。
- repos.rs 仓库授权、规则与生命周期。
- git.rs 执行引用策略、导入空仓校验、引用发布前取事件锁、隔离包提升与未决写入核对。
- transport.rs 为三个入口共用嵌入式 Git 会话、流量控制和传输期间的只读撤权复核。
- import_grants.rs 在进程内维护导入专用授权、撤销、父凭证和组织策略复核，限制一次空仓写入、只读引用核验及指定 LFS 对象传输。
- code.rs 提供可达提交解析、代码读取、流式 Raw 文件与 tar/zip 归档。提交详情和直接父提交补丁使用完整可达提交 ID，并受读取路径规则约束。文件提交先检查分支保护。
- discovery.rs 提供跨仓代码和统一资源搜索、版本比较、发布说明与来源证明。按仓选择持久索引或 Git，回退共享扫描预算，结构化代码查询使用 Git。逐页复核可见性和路径权限。
- search_cursor.rs 为代码、统一资源和符号检索签发、验证按 RPC 隔离的 15 分钟进程级签名游标。
- resource_search.rs 实现统一资源查询的索引读取、metadata 新鲜度核对、跨仓代码分页和实时回退，统一输出仓库短链接，按 Web 的系统路径清单转义冲突名称，代码与符号查询共享绑定提交和行号的地址。resource_search_knowledge.rs 适配 Wiki 当前页和仓库共享片段的索引读取、实时校验与回退。resource_search_tests.rs 保存统一资源搜索回归 fixture。
- discovery_versions.rs 实现版本比较、发布说明和发布来源证明，复用 discovery 的权限与路径校验。
- search_index.sql 追加格式 24，保存按仓库和 revision 划分的持久化搜索文档及增量构建状态。search_index_knowledge.sql 追加格式 25，扩展 Wiki 和仓库共享片段文档类型。search_index_symbols.sql 追加格式 26，保存常见语言的轻量声明符号。visibility.sql 追加格式 27，将仓库可见性 bool 字段重定义为 `public`。查询仍需实时复核可见性和路径权限。
- search_index.rs 在 search.index 任务中构建文档和符号，按 blob 与语言复用声明，分批写入完整代码行，已就绪的同一提交可单独更新元数据。search_symbols.rs 识别语言并提取行首声明。symbol_search.rs 处理授权过滤、版本绑定、签名游标、已读声明顺序校验和 Git 回退。
- search_index_api.rs 提供管理员文档与符号索引状态查询和全量重建任务入口，复用 search.index 调度器。
- issues.rs 管理工作项、多人指派、评论和检索。
- discussion_pages.rs 在每页重新授权后按评论 ID、数量及 3 MiB 编码预算分页，保留旧 ListComments 接口。
- relations.rs 维护 Issue 子任务、依赖与跨仓关联，按两端权限过滤。
- review_history.rs 按版本和记录游标分批读取评审与行内回复，另提供无本地版本的有界评审页。
- merge.rs 管理入队与出队，在合并前复核评审和必需检查的签发人权限。
- queue.rs 分页查询和轮询合并队列，管理执行失败退避和人工重试。
- queue.sql 创建合并队列退避状态表，随队列记录级联清理。
- releases.rs 区分标签缺失和读取错误，发布版本并传输附件流。
- lfs.sql 登记仓库范围的大文件 SHA-256 摘要与大小。
- lfs.rs 管理 LFS 对象流、短期凭据、派生复制、校验与回收。
- activity.rs 提供仓库事件订阅、游标续读、最新事件快照、通知与审计。
- export.rs 按仓库分批导出协作元数据、讨论、Wiki、共享片段与导入映射。
- backup.rs 冻结在线文件与数据库读视图，复制、核验、复查权限后发布，重启时清理冻结目录。
- maintenance.rs 恢复时优先原有管理员，共享备份目标检查、复制与发布逻辑，在实例锁内执行停服备份、校验、回收、恢复和凭证重置。
- restore_repo.rs 按当前权限和实例代次验证、切换及回滚单仓数据。
- monitor.rs 提供采样与启动时间，统计请求耗时、吞吐、磁盘和最近维护结果。
- upkeep.rs 在访问互斥保护下手动或定期巡检并回收独立仓库。
- rpc.rs 绑定 gRPC 接口与领域方法。
- keys.rs 管理用户和部署 SSH 公钥、使用记录、有效期、部署密钥轮换与撤销。
- policy.sql 新建引用规则与 SSH 访问策略，保留已有用户公钥。
- policy.rs 汇总生效策略，统一检查分支与标签规则、团队名单、CI 预览和受信检查。
- owners.rs 从 MR 目标分支解析 CODEOWNERS，按变更路径复核批准人并汇总缺失审批。
- signatures.rs 校验提交与附注标签中的 SSH 签名和当前密钥权限。
- projects.sql、projects.rs 定义跨仓项目、看板列和 Issue/MR 卡片，按项目和仓库双重授权。
- iterations.rs 管理项目迭代、时间范围、版本与卡片分配校验。
- saved.sql、saved.rs 保存个人代码查询定义，运行时重新解析可见仓库。

- org_profile.sql 追加格式 28，为组织保存像素头像种子并支持快照迁移。

- forum.sql、forum.rs 管理仓库讨论分类、主题、回复、采纳和通知。
- wiki.sql、wiki.rs 管理按路径追加的修订历史、恢复和快照分页。
- snippets.sql、snippets.rs 管理私有与共享代码片段、文件检索和版本更新。
- history.sql、history.rs 在仓库内隔离外部身份与编号，按来源和摘要去重并导入工作项和评审。

[PROTOCOL]: Update this header on change, then check AGENTS.md
