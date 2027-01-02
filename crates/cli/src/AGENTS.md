# crates/cli/src/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- lib.rs 解析全局参数，创建会话并统一输出、失败请求标识和退出码。
- auth.rs 校验和保存登录信息，发出邀请，首次激活和接受邀请要求提供账号邮箱。通过 `og auth email` 查看或更换本人登录与 Git 提交匹配邮箱。
- admin.rs 管理个人、站点集成与仓库服务令牌轮换，支持仅站点使用的永久凭据、部署公钥与轮换、用户、配额、实例审计、监控、在线备份和巡检回收。
- metrics.rs 导出 Prometheus 文本或向受信端点推送 OTLP 指标。
- api.rs 从内置描述符发出动态一元请求，支持匿名 Health 与 ProtoJSON，拒绝直接输出 Credential。
- repo.rs 定位仓库、转移、派生和克隆。仅同主机 opengit:// 继承环境令牌。
- mirror.rs 通过客户端 Git 导入和重试私有空仓库，批量导出、预演和周期性同步分支、标签、notes。
- import_git.rs 按 GitHub 或 GitLab 类型选取认证方式，限制 Git 子进程仅使用所核准的来源协议，在临时裸仓抓取时关闭自动维护和提交图写入，核对来源引用、默认分支和历史对象，按批扫描历史目录树，检查子模块及 LFS 指针。重试时再次读取来源公告、增量抓取并复核可达范围。发布时原子推送并回读。
- [import_refs.rs](import_refs.rs) 通过 Git HTTP(S) 助手获取 Web 预检的首次公告。协议 v2 请求 HEAD、分支、标签和 notes，旧协议复用探测时的公告。逐条筛选后交给共同的引用校验。
- import_retry.rs 仅为同任务的预检重试短时保留 Git 对象，检查授权范围、文件摘要、可用空间和缓存容量。只为当前公告仍可见的对象重建引用，清除失效历史。
- import_tree.rs 在临时裸仓复用隔离的 Git 进程，逐棵核对目录树 ID、类型、大小、原始名称和模式，按完整对象 ID 和子模块标记减少重复查询。小批次首次读取沿用 libgit2。
- import_git_tests.rs 验证多批历史目录树、非 UTF-8 文件名、共享对象、子模块、历史 LFS 指针和异常对象。
- import_state.rs 管理 og 单仓预检、独占状态文件、幂等建仓及按仓库 ID 恢复。
- import_lfs.rs 按批核对可用空间，每个任务最多同时下载和校验 4 个 LFS 对象，自建来源限同源下载，目标补传、回读和外部存储始终使用 HTTPS，隔离平台和存储凭证。
- import_worker.rs 通过本地受限套接字处理 Web 导入任务，核对 GitHub.com、GitLab.com、自建 GitLab 和 GHES 的实例与凭证类型。只有自建 GitLab 可直接使用 HTTP，来源协议、主机、端口与路径前缀须和凭证实例一致。等待连接名额后接收本地请求，管理临时快照、重试缓存和取消，向本机调度器报告仍在占用执行槽的任务。
- project.rs 管理跨仓 Projects、看板列、迭代和 Issue/MR 卡片。
- code.rs 查询代码，维护分支、保护规则和提交，下载归档。提交列表与详情的 JSON 用 `author_logins` 提供完整提交 ID 对应的平台账号。
- search.rs 跨仓搜索代码和轻量符号，保存、查看和重跑个人查询，报告分页与扫描状态，并管理管理员持久索引状态和全量重建任务。
- items.rs 共用 Issue 和 MR 流程。支持多人指派、子任务、依赖、跨仓关联、快照更新、评审历史分段续读和撤回标记、预览、排队、退避查询、重试和多策略合并。
- delivery.rs 共用通知与指标的 HTTP 投递限制，订阅仓库事件，筛选和重投签名 Webhook 或加密邮件。
- state.rs 绑定仓库与目标，锁定任务文件，记录游标与尝试历史。
- release.rs 发布版本，分块传输和校验附件。
- account.rs 操作组织改名、删除、成员、SSH 公钥与通知。

- forum.rs 管理仓库讨论、分类、回复和答案。
- wiki.rs 读写页面、恢复修订和按快照导出 Markdown。
- history.rs 读取 GitHub 离线 JSON 并校验来源，支持通用 JSONL，分批提交并查询编号映射。

[PROTOCOL]: Update this header on change, then check AGENTS.md
