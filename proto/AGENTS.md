# proto/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

根目录的 sdk/go/generate.sh 从本目录生成完整 Go 绑定。

- opengit.proto 定义 opengit.v1 的请求与错误元数据约定、站点管理能力探测、幂等回执键、用户名或邮箱登录、带邮箱注册、本人账号邮箱读写、本人改密、受限令牌身份查询、站点用户映射、项目成员与换发、实例指纹、可达提交解析、历史与指定父提交差异、流式 Raw 文件、tar/zip 归档、个人头像、通知邮箱、部署配置与系统运行参数读写、Web 事件流限额查询、系统发信配置、管理员测试邮件、用户创建、角色分配、启停与删除、语言偏好、仓库 Webhook、事件游标续读与最新一页快照、管理接口、Admin 账号邮箱、组织、仓库与项目目录，管理员建仓、更新与回收站操作、组织改名和删除前的资料核对、项目创建与带版本的更新和删除、组织权限和组织邮件通知、Issue 标签存在性检查、指派候选分页、指派与关联、跨仓项目、看板与迭代、代码检索与个人查询、一次性仓库导入与 LFS 清单授权、导入保护能力、发布来源、生效引用策略、跨仓快照更新、评审历史、合并预览、队列分页与重试、CI 服务令牌轮换、SSH 密钥轮换和可选 Git 双向流。

- repository.proto 定义仓库、管理员目录筛选与摘要、按版本修改和回收站确认、路径权限、原生 Git 流、文件变更和代码查询消息。Git 首帧 Frame.stateless 和 Frame.advertise 选择无状态传输和引用发现。Repository.upstream_id 提供 Fork 可见的直接上游仓库 ID，CodeData.author_logins 按完整提交 ID 返回匹配账号。opengit.proto 公开导入该模块。
- identity.proto 定义账号、注册邮箱与本人账号邮箱、随机头像、偏好、系统邮箱、测试邮件收件地址、含账号邮箱的管理员专用用户列表、管理员创建账号与分配实例角色的请求、密码、令牌签发、站点工号匹配能力与用户映射、项目成员与操作凭据、本人身份和主页统计/布局的输入和输出。
- webhooks.proto 定义仓库订阅输入、并发版本、只写签名密钥与最近投递结果。
- discovery.proto 定义代码检索、统一资源搜索、P3 轻量符号搜索、个人保存查询和版本比较消息，VersionCommit.author_login 提供匹配的作者账号。
- search_index.proto 定义管理员文档与符号索引状态和全量重建消息。
- forum.proto 定义讨论分类、主题、回复与采纳答案消息。
- wiki.proto 定义 Wiki 编辑、修订、历史与导出分页消息。
- imports.proto 定义受限仓库导入授权和 LFS 清单条目。
- history.proto 定义协作历史批次、来源标识和本地编号映射。
- platform_tasks.proto 定义平台任务提交、查询、取消和重试消息。任务类型策略、执行槽、租约和恢复由 Rust 服务端调度器负责。

- reviews.proto 定义评审与评论删除、按数量和字节预算限制的评论及无快照评审分页、快照历史、版本内续读游标和合并队列状态。
- upkeep.proto 定义带版本的部署配置、监听快照、精确 Webhook 例外、在线备份、监控和采样时间、巡检与回收报告，以及带版本的系统运行参数和 Web 事件流可读的三项限额。

[PROTOCOL]: Update this header on change, then check AGENTS.md
