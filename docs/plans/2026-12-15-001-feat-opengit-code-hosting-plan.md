---
title: "feat: OpenGit 轻量私有代码托管平台"
type: feat
status: active
date: 2026-12-15
deepened: 2026-12-15
---

<!--
[INPUT]: 私有部署需求、产品能力地图和技术设计。
[OUTPUT]: 交付依赖、计划文件、测试场景与各阶段验收门槛。
[POS]: OpenGit 项目的实施入口。勾选项只表示已验证的交付。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 项目实施计划

**目标**是在一台离线主机上完成安装、协作、交付和恢复。
开发者只需 Git 和本地适配器即可同步代码。其他客户端只使用 gRPC。
仓库起点为空。以下保留原设计和拟建路径，1.0.0 采用单包结构。1.1.0 拆分为[多包工作区](../../crates/AGENTS.md)，增加原生 Git 接入。
勾选表示该单元的基础工作流已落地并通过集成测试。
场景级证据和未验证边界见[验收记录](../validation.md)。
实现路径见[源码地图](../../src/AGENTS.md)，运行限制见[兼容说明](../compatibility.md)。

先读[产品规划](../product.md)确认范围，再读[技术设计](../architecture.md)确认权限和存储规则。
1.0 以 M2 为交付线。M3 与 M4 的功能及准入条件见产品规划。

## 需求与验收对应

| 编号 | 来源与决策 | 验收依据 |
|---|---|---|
| R1 | 轻量、私有、自主部署。单机一个常驻服务，SQLite 和本地文件 | U01、U02、U07、U13。离线安装，量化资源，换机还原 |
| R2 | Rust，仅 gRPC，无界面。协议可独立生成客户端 | U01、U05、U06、U13。真实 Git 和生成客户端走同一监听地址 |
| R3 | GitHub 式身份、组织、团队、仓库和代码托管 | U03 至 U06。成员离职、仓库转移和推送规则有一致结果 |
| R4 | 完整协作链，含 Issue、MR、评审、检查和 Release | U08 至 U11。由需求追溯至合并提交和发布附件 |
| R5 | 示例之外的能力，含发现、通知、集成、审计、迁移、升级和恢复 | U02、U07、U09、U12、U13。按角色走完五条工作流 |

## 为什么先做传输和恢复

最早消除两个风险。第一，纯 gRPC 要能承载真实 Git 会话。第二，轻量部署必须能恢复数据库之外的代码。
因此 M0 验证协议与中断行为。M1 通过换机恢复后才用真实私有仓库试点。
M2 先交付外部检查接入。执行第三方代码的 Runner 留在隔离扩展中。

下图只说明实施依赖。每个单元的文字列出直接前置条件。

```mermaid
flowchart TB
    U01[01 传输验证] --> U02[02 存储与运行基础]
    U02 --> U03[03 身份与组织]
    U03 --> U04[04 仓库生命周期]
    U04 --> U05[05 受控 Git 读写]
    U05 --> U06[06 代码访问与迁移]
    U06 --> U07[07 单机交付与恢复]
    U07 --> U08[08 Issue 与协作]
    U07 --> U09[09 事件与检查]
    U07 --> U11[11 版本与附件]
    U08 --> U10[10 评审与合并]
    U09 --> U10
    U10 --> U12[12 检索与通知]
    U11 --> U12
    U12 --> U13[13 整体验收]
```

## M0 · 可行性

- [x] **U01 · 纯 gRPC 的 Git 原型**　R1、R2。无前置。

  路径为 `Cargo.toml`、`proto/opengit/v1/git.proto`、`crates/api/build.rs`、`crates/helper/src/main.rs`、`crates/server/src/transport.rs` 和 `crates/server/tests/git_transport.rs`。

  只绑定回环地址与临时裸仓库。验证 remote helper 的完整双向流。确定 Git 版本范围、握手、子进程退出、取消和背压。验证结束后移除原型的免认证入口。

  1. 从空仓库开始，首次推送默认分支和标签。第二个客户端克隆并增量拉取，引用与对象一致。
  2. 服务端先发送引用通告，客户端半关闭后仍能收到最终状态。慢速接收时无死锁，队列受限。
  3. 中途断线、子进程失败和服务拒绝分别可辨认。适配器非零退出，无遗留进程。缺适配器时安装说明给出诊断。

- [x] **U02 · 单机运行基础与恢复原型**　R1、R5。依赖 U01。

  路径为 `crates/server/src/main.rs`、`crates/server/src/store.rs`、`crates/server/src/operations.rs`、`migrations/001_core.sql`、`proto/opengit/v1/common.proto` 和 `crates/server/tests/recovery.rs`。

  建立版本化迁移、实例锁、配置、健康状态、错误映射、审计和事件表。在临时仓库验证意图记录与实际引用的核对。固定工具链与依赖版本，保存测量基线。

  1. 空目录启动可重复，第二个实例拒绝接管。外键失效、版本不符和只读卷给出可定位原因。
  2. 在写意图前、推进引用后、提交事件后分别中断。重启只记录一次结果。意外引用值隔离。
  3. 慢流并存时，元数据仍可读写。队列饱和有明确错误，任务在重启后能继续。

**M0 通过条件**。保存 Git 兼容记录、峰值内存和故障恢复证据。无法证明可靠传输时，先解决协议问题，不增加其他服务端协议。

## M1 · 可自托管

- [x] **U03 · 身份、组织、团队与统一授权**　R3。依赖 U02。

  路径为 `proto/opengit/v1/identity.proto`、`crates/server/src/identity.rs`、`crates/server/src/access.rs`、`migrations/002_identity.sql` 和 `crates/server/tests/access.rs`。

  建立账号、个人资料、组织、成员检索、团队、授权和令牌。启用 TLS 与凭证过滤。按技术设计的角色表覆盖读、写、管理和组织边界。

  1. 两个并发激活请求只创建一个管理员。邀请过期、重复使用和最后一位所有者退出均被拒绝。
  2. 用户与组织名称大小写冲突时拒绝抢占。直接授权与团队授权叠加，移除一条后仍按剩余授权判断。
  3. 令牌轮换或账号停用后旧令牌失效。离线恢复需持有主机权限并留下审计。日志中无凭证。

- [x] **U04 · 仓库生命周期**　R3。依赖 U03。

  路径为 `proto/opengit/v1/repository.proto`、`crates/server/src/repository.rs`、`migrations/003_repositories.sql` 和 `crates/server/tests/repository.rs`。

  建立个人与组织仓库、可见性、默认分支、协作者和配额。用稳定 ID 隔离目录。创建和清理沿用 U02 的操作记录。

  1. 同一所有者并发创建同名仓库只成功一次。不同所有者可重名。初始化磁盘失败不暴露空记录。
  2. 改名后 ID 和历史不变。旧地址不能指向其他仓库。目标接受转移前原授权保持有效，接受后移除旧组织授权并重算访问。
  3. 归档禁止内容变更，允许管理员解档。软删除立即阻断访问。到期清理与还原并发时只有一方成功。

- [x] **U05 · 真实仓库的受控 Git 会话**　R2、R3。依赖 U04。

  路径为 `crates/server/src/transport.rs`、`crates/server/src/git.rs`、`crates/server/src/rules.rs`、`crates/helper/src/credentials.rs` 和 `crates/server/tests/push_policy.rs`。

  以 U03、U04 取代原型路径。将引用策略、接收隔离、进程限制、写入串行化与审计串起来。所有客户端命令均映射到固定服务。

  1. 普通读取者可克隆但不能推送。无权用户不能枚举引用。模拟撤权与引用提交竞争，两种提交顺序均符合授权和审计规则。
  2. 允许第一次建立默认分支。拒绝强推、删除默认分支、写内部引用和超额上传。核对实际引用与逐项结果。
  3. 两次并发推送基于同一旧值，过期一方不覆盖新值。进程被终止后可核对并重试，不重复记账。

- [x] **U06 · 代码访问与可迁移性**　R2、R3。依赖 U05。

  路径为 `proto/opengit/v1/code.proto`、`crates/server/src/code.rs`、`crates/server/src/archive.rs` 和 `crates/server/tests/code.rs`。

  提供分支、标签、提交历史、目录树、文件、比较和源码归档。迁入端使用客户端已有本地仓库。服务不代用户访问任意来源地址。

  1. 带多个分支、附注标签、二进制和中文路径的仓库迁入再导出，可达提交与预期一致。
  2. 空仓库、删除的引用和超大差异有明确结果。分块下载可取消。归档不能解析到仓库外文件。
  3. 其他仓库的提交 ID、猜测的对象 ID、路径穿越和符号链接均不能越权读取。

- [x] **U07 · 离线安装与换机恢复**　R1、R5。依赖 U06。

  路径为 `crates/server/src/maintenance.rs`、`proto/opengit/v1/admin.proto`、`packaging/Containerfile`、`docs/operations.md` 和 `crates/server/tests/restore.rs`。

  提供离线包与容器、数据目录自检、容量告警、Git 维护、备份清单、升级迁移、保留策略与恢复手册。恢复在停止服务后写入新目录。

  1. 隔离网络从空机器安装，创建私有仓库并推送。仅 gRPC 可达。服务重启后可再次克隆。
  2. 写流活跃时发起备份，排空或超时退出。恢复到第二台机器后核对引用、权限、审计和可克隆性。
  3. 缺失对象、清单不符和迁移中断均不覆盖正常实例。旧程序拒绝打开新格式。验证完整回退。
  4. 备份后撤销成员再恢复旧备份。旧凭证失效，复核权限前远程访问保持关闭。

**M1 通过条件**。真实 Git 客户端可迁入、协作和导出。断网安装、停机恢复、越权拒绝和磁盘不足均有演练记录。只有测试数据通过后才进入自托管试点。

## M2 · 团队版 1.0

U08、U09、U11 的业务开发彼此独立。数据库迁移按编号合入。分别验证空库初始化和 M1 原地升级。

- [x] **U08 · Issue 与共享协作模型**　R4。依赖 U07。

  路径为 `proto/opengit/v1/issues.proto`、`crates/server/src/issues.rs`、`crates/server/src/comments.rs`、`migrations/004_work_items.sql` 和 `crates/server/tests/issues.rs`。

  建立仓库内的工作项、评论、指派、标签、里程碑、模板与时间线。工作项按类型区分 Issue 和 MR。共享编号，保留编辑、关闭与重开记录。

  1. 并发建单无重复编号。相同幂等键重发只产生一条记录和一个事件。内容变化则报告冲突。
  2. 跨仓标签、越权指派、过期版本更新均失败。普通用户只能编辑自己的评论。
  3. 模板创建、提及、关闭与重开产生有序时间线。过滤后连续翻页无重复项。

- [x] **U09 · 事件订阅、机器身份与检查**　R4、R5。依赖 U07。

  路径为 `proto/opengit/v1/events.proto`、`proto/opengit/v1/checks.proto`、`crates/server/src/events.rs`、`crates/server/src/checks.rs`、`migrations/005_checks.sql` 和 `crates/server/tests/checks.rs`。

  在 U02 的事件表上提供按仓库续读、令牌范围和调用配额。外部 CI 消费推送事件，并按提交报告排队、执行和终态。首版不内置执行器。

  1. 消费者断开后续读，重放相同事件只更新一次检查。游标过期时能从快照恢复。
  2. 伪造检查来源、旧批次迟到、跨仓上报和撤销后的令牌均不能使当前检查通过。
  3. 慢消费者触发限流，不阻碍推送。撤权后断开订阅，历史重放也不能越权。

- [x] **U10 · MR、评审与安全合并**　R4。依赖 U08、U09。

  路径为 `proto/opengit/v1/merge_requests.proto`、`crates/server/src/reviews.rs`、`crates/server/src/merge.rs`、`migrations/006_reviews.sql` 和 `crates/server/tests/merge.rs`。

  先完成草稿、评审请求、差异、行内讨论、请求修改和合并条件查询。再接入分支规则、合并提交与压缩合并。更新引用与文件提交都复用 U05。补齐行归属和提交评论。

  1. Issue 与 MR 连续编号。草稿、同源同目标、缺失分支、无变更、冲突和未满足规则分别返回原因。
  2. 新提交使旧审批和检查失效。作者不能自批。修订后的过时线程保留历史。直接推送和文件接口都不能绕过保护。
  3. 合并前源或目标发生变化时拒绝过期请求。两个维护者同时操作只推进一次。验证两种合并策略的父提交。
  4. 推进成功后模拟数据库写入失败。重启后 MR 终态、默认分支的关联 Issue 关闭和事件各发生一次。
  5. 关闭后重开需复核分支与权限。已合并 MR 不能重开。删除源分支并完成垃圾回收后仍可查阅保留期内的评审差异。

- [x] **U11 · Release 和不可变附件**　R4。依赖 U07。

  路径为 `proto/opengit/v1/releases.proto`、`crates/server/src/releases.rs`、`crates/server/src/blobs.rs`、`migrations/007_releases.sql` 和 `crates/server/tests/releases.rs`。

  支持草稿、预发布、正式发布、撤回、说明编辑、附件传输和最新稳定版。附件经过分块暂存、摘要校验、持久化和登记。扩展 U07 的备份清单。

  1. 已有附注标签保持原对象，缺标签从指定提交建立。草稿受限。预发布不替代最新稳定版。
  2. 上传取消、同名冲突、校验失败和磁盘耗尽均无可见半成品。重试不会重复占额。
  3. 已发布标签不能被推送改写。撤回或删除发布不删除标签。无权用户拿到附件 ID 仍无法下载。

- [x] **U12 · 搜索、个人工作与通知**　R5。依赖 U10、U11。

  路径为 `proto/opengit/v1/discovery.proto`、`crates/server/src/search.rs`、`crates/server/src/inbox.rs`、`migrations/008_discovery.sql` 和 `crates/server/tests/discovery.rs`。

  提供主题、收藏、关注、仓库动态、安全策略文件发现、工作项检索、单仓代码搜索、待办、通知和已读状态。以事件派生通知与索引，权限判断读取当前授权。

  1. 按状态、作者、指派与标签过滤。短中文词和大仓库搜索受预算约束，截断时返回可识别标志。
  2. 多次重放同一提及只生成一条通知。本人操作、静音、关注和已读切换符合订阅规则。
  3. 撤权后标题、摘要、计数和旧游标均不泄露内容。重建索引与重启不改变授权或已读状态。

- [x] **U13 · 完整交付验收**　R1 至 R5。依赖 U12。

  路径为 `crates/server/src/export.rs`、`crates/server/tests/journeys.rs`、`crates/server/tests/upgrade.rs`、`crates/server/tests/resource_budget.rs`、`docs/operations.md` 和 `docs/compatibility.md`。

  完成协作数据与审计导出、健康统计、运维手册、客户端接入说明和协议兼容检查。用真实磁盘、生成客户端、独立 Git 进程和第二套空目录执行以下验收。

  1. 两名用户完成建组织、迁仓、建单、推送、评审、外部检查、合并、发布和通知。能从附件追溯到合并提交与 Issue。
  2. 从 M1 数据升级后复测。恢复包含附件的整套备份，逐项比对摘要、引用、权限、评审与发布。损坏备份不能上线。
  3. 运行资源基准，记录冷启动、空闲、并发、限流和取消后的回收结果。旧版客户端仍可完成其原有工作。
  4. 恢复旧备份后使用原事件游标，要求重新同步。导出协作数据时验证无跨仓信息、令牌和密钥。

## 轻量部署的建议验收预算

以下均为待测目标。先在 M0 记录基线，在 M1 和 M2 用同一环境复测。记录硬件、Git 版本、数据分布、采样窗口和失败率。

| 条件 | 初始目标 | 超标处理 |
|---|---|---|
| Linux，2 vCPU、2 GiB 内存、本地 SSD，隔离公网 | 一个常驻进程，一个 gRPC 地址。空库启动 10 秒内就绪，空闲 5 分钟后服务 RSS ≤ 128 MiB | 分析常驻缓存与后台任务，先削减默认开销 |
| 20 个账号、100 个仓库、1 万工作项，10 个并发客户端 | 局域网连续 10 分钟读写比 9 比 1。普通元数据 RPC 的 P95 ≤ 200 ms。无静默丢写 | 分解 SQL、写队列与磁盘等待。持续超标再评估数据库切换 |
| 单路传输 1 GiB 仓库，另一路慢速读取 | 服务和 Git 子进程总峰值 ≤ 1 GiB。中断后 30 秒内回收会话，引用状态可解释 | 限制打包内存、并发和队列，禁止整包驻留 |
| 含仓库、协作记录和附件的一致性备份 | 空机恢复后清单核对全部通过。报告停写时长、恢复时长和最近一次可恢复时间点 | 存疑数据隔离。按实测备份频率与恢复耗时制定运行目标 |

## 发布前检查

- 以[产品规划](../product.md)的五条流程为准。M2 通过前不宣称 1.0 可用。预算未达标需明确记录瓶颈和调整原因。
- 每次新增模块同步更新目录地图和业务文件头。协议变更记录兼容性与迁移影响。服务升级包和适配器公布各自支持范围。
- M3 优先从实际使用中的跨仓协作、规划与迁移缺口选题。M4 要先验证隔离、资源成本和停用路径。各扩展单独立项。

## 参考依据

GitHub 的资源与权限语义参考[仓库](https://docs.github.com/en/rest/repos/repos)、[成员](https://docs.github.com/en/rest/orgs/members)、[引用规则](https://docs.github.com/en/rest/repos/rules)、[Issue](https://docs.github.com/en/rest/issues/issues)、[Pull Request](https://docs.github.com/en/rest/pulls/pulls)、[评审](https://docs.github.com/en/rest/pulls/reviews)、[检查](https://docs.github.com/en/rest/checks/runs)、[通知](https://docs.github.com/en/rest/activity/notifications)、[Release](https://docs.github.com/en/rest/releases/releases)、[附件](https://docs.github.com/en/rest/releases/assets)和[工作流](https://docs.github.com/en/rest/actions/workflow-runs)。
传输、数据库和恢复依据见[技术设计](../architecture.md)。
