<!--
[INPUT]: Rust 2024 服务端、协议库、Git 适配器和临时实例、锁等待、负载和运维快照。
[OUTPUT]: OpenGit 发布前审查发现、修复位置与回归入口。
[POS]: 记录风险判断，测试范围见 validation.md。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 发布前代码审查

## 1.7 开发版

- PostgreSQL 的事件锁可能在 Git 引用落盘之后等待超时。隔离库复现了请求失败却出现新分支、保留未决日志并阻塞备份。[引用提交](../crates/core/src/git.rs)现先取得事件锁。用[并发测试](../tests/scenarios/concurrency.rs)验证超时不变更引用，随后写入和备份成功。
- Linux 容器将 `pending` 重复挂载为备份卷时，快照目录被误当作待恢复日志，停服核验失败。[目录检查](../crates/core/src/maintenance.rs)核对实际设备号和 inode。在同样的重复挂载下确认拒绝备份且停服核验通过。临时目录创建时即设私有权限。
- restic 标签变更输出同时包含 ID 和统计记录。jq 1.6 曾因最后一行无 ID 将成功判为失败。[归档脚本](../packaging/opengit-archive.sh)读取完整响应，只接受唯一匹配的 ID。[隔离回归](../packaging/check-archive.py)覆盖正常归档、部分上传、保留与整库恢复。
- SQLite 在长时间并发写入时曾出现超过 5 秒的请求。[事务执行器](../crates/core/src/store.rs)现将普通写请求排队并保留空闲连接，保持原有持久性设置。测试覆盖写锁等待时读取和重启回读。[完整负载](load.md)按原时限判断，不自动重试。
- 合并队列失败退避原先只保存在服务进程内，重启会立即重复尝试。[queue.sql](../crates/core/src/queue.sql)新增格式 12 迁移，将失败次数、原因和下一次重试时间写入数据库。列表、人工重试、轮询和成功清理共用该记录，快照字段同步更新。

## 1.6.1

- 合并队列总从前 64 项扫描，且线性合并失败可中断整批。merge.rs 固定每轮上界、按三列游标续读，每项分开提交并复核令牌、权限和分支。queue.rs 在两类阻塞场景下都检查第二个仓库完成合并。
- 单个评审版本可能超出响应预算。review_history.rs 分批读取决定与讨论，保留旧客户端边界。reviews.rs 检查游标、回复和大版本。
- CI 令牌撤销后，引用旧签发人的检查会一直等待。服务令牌轮换在同一事务更新规则和切换凭据。policy.rs 验证轮换后需重新上报。

## 1.6.0

- [单仓恢复](../crates/core/src/restore_repo.rs)原先删除请求记录，导致旧幂等键重复创建 Issue。现清除响应并保留键，旧请求返回 Aborted。[回归](../tests/scenarios/restore_repo.rs)先复现重复创建，再确认新请求紧接原编号。
- SQLite 释放的评审编号可能被另一仓复用，使较新的备份恢复失败。恢复与物理清除前保留历史最大编号，[普通和导入评审](../crates/core/src/merge.rs)统一分配。已复测两个仓库交替导入、两次回退和映射重放。
- [在线备份](../crates/core/src/maintenance.rs)在写事务内另开一致读视图，拒绝待恢复写入和活跃推送。以设备号和 inode 检查暂存目录，防止绑定挂载绕过路径判断造成递归复制。发布目录禁止覆盖。[回归](../tests/scenarios/backup.rs)从并发快照还原并核对数据库与标签。
- [在线回收](../crates/core/src/upkeep.rs)按仓取得独占访问权。已有 Git 读写流和慢速归档会阻止回收该仓，其他仓库仍可继续。恢复中断测试模拟文件切换阶段，未模拟真实介质掉电。

## 1.5.0

- [跨仓更新](../crates/core/src/collaboration.rs)按登记的 Fork ID 与原分支取源，不允许目标管理员替作者发布新提交。回归覆盖源分支前进、版本冲突、撤权、重复更新和变基后的实际提交图。
- [历史查询](../crates/core/src/merge.rs)中同一提交可能对应多个目标版本，重复展示不应重复计算批准票。按提交归组并限制返回大小，逐页复查权限。命中多条分支规则时只计算一次 CODEOWNERS。

## 1.4.0

- [部署密钥](../crates/core/src/keys.rs)的 SSH 角色和分支名单取决于原登记人。双管理员测试复现了轮换改变登记人的问题，现仅允许原登记人在仍有管理权限时轮换。[回归测试](../tests/scenarios/policy.rs)核对拒绝后原密钥仍能克隆。
- [离线包](../packaging/bundle.sh)原先漏收两份新指南，已加入白名单。镜像预演测试核对两端引用和状态文件，Webhook 重投测试核对原游标及过滤范围。

## 1.3.0

审查以 `v1.2.0` 为基准，覆盖 Rust 2024 多包项目的服务、CLI、协议、数据库升级和发布流程。项目未声明最低编译器版本。本次使用 Rust 1.100.1。

| 优先级 | 约束与影响 | 修复位置 | 回归测试 |
|---|---|---|---|
| 高 | 评论或评审只能关联 URL 路径指定的父项。查询参数末尾的 `/24` 会使第 23 项评论误挂到第 24 项。 | [history.rs 第 147 行](../crates/cli/src/history.rs#L147) 只解析校验后的父项路径，编号须为正整数。 | `cli_github_and_resume` 回读两条父项的原编号和本地编号。 |
| 高 | 看板写入已提交，叠加备注后的卡片响应超过 4 MiB，客户端报错且列表不可读。 | [projects.rs 第 293 行](../crates/core/src/projects.rs#L293) 统一限制新增、更新和列表中的卡片体积，超大时省略内嵌工作项。 | `oversized_card_remains_editable` 复现 4198052 字节响应，回读卡片与原始标签。 |
| 中 | 评论及评审的自身 URL 和父项 URL 可能来自不同仓库。 | [history.rs 第 238 行](../crates/cli/src/history.rs#L238) 在分批提交前校验所有已提供的记录 URL。 | `cli_github_and_resume` 检查拒绝混合来源后映射仍为空。 |
| 中 | 只写令牌的省略字段被当作真实值，关闭讨论后仍显示开放。 | [forum.rs 第 370 行](../crates/cli/src/forum.rs#L370) 仅显示服务端确认的 ID 和版本。 | `og_discussion` 检查文本及 JSON 回执，再用完整令牌查看实际状态。 |
| 中 | 显式空仓库名会意外操作个人私有片段。 | [snippets.rs 第 108 行](../crates/cli/src/snippets.rs#L108) 区分省略和空参数，拒绝空仓库名。 | `snippet_cli` 确认拒绝后私有列表为空。 |
| 中 | 同一仓库按名称和 ID 重复传入，缺失分支的结果与保存后重跑不一致。 | [discovery.rs 第 338 行](../crates/core/src/discovery.rs#L338) 在鉴权和去重后确认检索范围。 | `saved_search_permissions_and_versions` 检查重复仓库和缺失分支返回 NotFound。 |

保留了空仓导入的服务端版本复核、跨仓读取的实时鉴权、历史作者隔离和数据库迁移事务。严格 Clippy 作为发布检查，额外的 pedantic 扫描仍有文档、传值和风格建议。升级、恢复和离线包的验证范围见[验收记录](validation.md)。

## 1.1.0

审查 Rust 2024 多包项目。根包为应用。九个内部库按协议、存储、权限与客户端边界核对。项目未声明最低编译器版本。验证工具链为 Rust 1.100.1。

| 优先级 | 违反的约束与影响 | 修复位置 | 验证 |
|---|---|---|---|
| 高 | WAL 检查点受旧读事务阻塞时，直接复制主库会漏掉已提交数据。备份必须包含最新已提交事务。 | [maintenance.rs](../crates/core/src/maintenance.rs) 在实例锁内调用 SQLite 备份接口。 | backup_includes_wal_with_an_old_reader 先复现缺行，再从备份读出最新值。 |
| 高 | 离线命令跳过数据库版本检查。旧程序能对新数据库执行恢复和回收。 | [store.rs](../crates/core/src/store.rs) 统一版本检查。[maintenance.rs](../crates/core/src/maintenance.rs) 在核对未决写入前拒绝不支持的版本。 | fresh_instance_and_damaged_backup 验证版本 99 下启动、校验、GC 和管理员重置均失败。 |
| 中 | CommitFile 把可执行文件和符号链接改为普通文件。仅编辑内容必须保留模式。 | [git/lib.rs](../crates/git/src/lib.rs) 沿用原模式，拒绝覆盖目录与子模块。 | file_edits_preserve_modes_and_reject_before_writing 用 Git 读回 100755 与 120000。 |
| 中 | 受保护分支拒绝直接编辑前已写入三个对象，浪费仓库配额。 | [code.rs](../crates/core/src/code.rs) 在建对象前检查规则，更新引用时再检查。文件和标签写入区分引用缺失与读取失败。 | 同一测试验证拒绝前后对象计数一致。 |
| 中 | 本地仓库推断和凭证助手继承多余的令牌、激活和恢复密钥。子进程应仅持有必需凭证。 | [client.rs](../crates/remote/src/client.rs) 统一移除 OpenGit 环境密钥。[repo.rs](../crates/cli/src/repo.rs) 仅在环境登录克隆时传递同主机令牌。 | git_subprocess_credentials 用临时 Git 检查环境，并验证真实克隆。 |
| 低 | Health 不返回数据库版本，文本输出仍显示空字段。 | [cli/lib.rs](../crates/cli/src/lib.rs) 只显示服务版本和就绪状态。管理员可用 Stats 查看数据库版本。 | 镜像启动后检查 og health。 |

保留单仓写锁、隔离包验证、引用提交前复核和 MR 双端校验。检查了工作流的只读构建权限、标签版本和双平台镜像清单。常规 Clippy 禁止警告。额外的 pedantic 检查仍有文档、传值和风格建议，含生成代码。多引用推送与停服升级限制见[兼容说明](compatibility.md)。
