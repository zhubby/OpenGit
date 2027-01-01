<!--
[INPUT]: 1.18.6 主线与标签流水线、公开发布制品和生产验收，1.18.5 本地候选、双库升级与回退、账号安全、持续负载和制品放行门禁，1.18.4 双库真实 Web 与交互恢复、1.17 与当前开发树的 Protocol 双向测试、仓库 Webhook、仓库导入、真实协作与权限、双语与字体平台回归、真实 Admin 授权与数据、常驻集群与 Tailscale 链路、通知铃铛与认证浏览器验收、实例进程、Git 和 og 命令、多用户授权、探针与 SSE 故障、隔离 Kubernetes、协作历史、备份恢复、自动巡检、加密归档、并发负载、数据库迁移、跨引擎恢复、容器和构建输出。
[OUTPUT]: OpenGit 1.18.6 和 1.18.5 正式放行、生产验收、双架构制品、独立主机恢复、标签后修复与历次验收证据。
[POS]: 区分交付、实测与待验证项，供发布检查使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 验收记录

## 2027-01-01 · 1.18.6 正式放行

[v1.18.6](https://github.com/zhubby/OpenGit/releases/tag/v1.18.6) 于 02:23:42 UTC 正式发布。签注标签指向 `a46819b24ec2de1c2920368c643b20477fd1dbcb`。本版修复[在线备份与引用事务日志清理的并发问题](operations.md#在线备份)和 [PostgreSQL 迁移语句时限](database.md#升级当前实例)，更新离线指南和 Web 管理员手册。

- [主线 CI](https://github.com/zhubby/OpenGit/actions/runs/53066856248) 与[标签 CI](https://github.com/zhubby/OpenGit/actions/runs/53071364216) 均通过。两轮的 SQLite、PostgreSQL 真实 TLS 报告各为每库 16 套 149 项通过，均无跳过、失败或不稳定项。安全 Cookie、环境清理、令牌撤销和 SQLite 慢读检查均通过。
- Linux AMD64 和 ARM64 的清单均为 `dirty=false`，源码输入 SHA-256 均为 `15073eb56cf96f0b05d8cbeb1a63f8d6b055f6dd7981d738568180f2ee3be33d`。两个架构的协议一致，均为 242 个 RPC、数据格式 36。同架构两轮构建的四个程序摘要逐一相符。标签 AMD64 程序与同提交构建的 Web、导入镜像通过本地 Compose HTTPS 验收。
- 重新下载并验证 GitHub 发布的全部 9 项资产。发布页摘要、校验清单和标签构建产物一致。GHCR 的 `1.18.6` 和放行时的 `latest` 均指向 `sha256:c6f10270d3e5fb8e872cfc245c4aceade515f168618f4b86a9d3d11747188481`。两种架构的镜像配置 ID 与各自清单相符。
- [生产升级与验收](cluster.md#1186-生产升级与验收)通过。生产此前已使用格式 36。从 1.18.5 正式版的格式 35 升级时，旧单仓委托映射及其凭据会被删除，两个旧委托 RPC 由七个站点 RPC 取代。使用旧委托的集成须按[升级与回退指南](deploy.md#1186-升级与回退)重新接入。

## 2026-12-31 · 1.18.5 正式放行

[v1.18.5](https://github.com/zhubby/OpenGit/releases/tag/v1.18.5) 于 16:20:55 UTC 正式发布。签注标签指向 `0dd6c41e02e981f48f6bf51648d7e1f30a6b3b90`。Linux AMD64、ARM64 两份清单的 `dirty` 均为 `false`，源码输入摘要均为 `c95256735d74869f2eb4237cc6a58386b250db623e5c45b6b70ab2873381711d`，与本地 RC3 一致。协议保持 237 个 RPC，数据库格式为 35。

- [主线 CI](https://github.com/zhubby/OpenGit/actions/runs/52986132572)、[Go SDK](https://github.com/zhubby/OpenGit/actions/runs/52986132415) 和[标签 CI 第二轮](https://github.com/zhubby/OpenGit/actions/runs/52991267117)通过。主线和标签两轮的 SQLite、PostgreSQL 真实 Web 报告均为每库 16 套 149 项通过，跳过、失败与不稳定项均为零。
- 两种原生 Linux 环境均通过离线安装和 Compose HTTPS 验收。按架构比对两次流水线的 Core、og、导入进程与 Git 适配器，四个程序的摘要分别一致。Web 和导入镜像的构建方式见[部署指南](deploy.md#准备镜像)。
- 从 GitHub 重新下载全部 9 项资产。发布页摘要、校验清单和标签 CI 制品相符。GHCR 的版本与当时的 latest 均指向 `sha256:77636fa08f7f3d684d61f93c7febd9109ed7b5c813d9d5dcff64da0520dfa0da`。两个平台的镜像配置 ID 分别与标签清单一致。
- 两台独立物理主机上的 Linux ARM64 与 AMD64 用同一份合成快照分别完成 13 项[恢复检查](../deploy/test-cross-platform-restore.py)，临时资源已清理。快照清单 SHA-256 为 `482cbb4da1bd66c7e8520d826826ad826f763f018dfca9a64579ad7ad1e7f85e`。该演练未使用生产数据。

**标签与主线的差异。** 首轮标签 CI 在 Git 引用变更提交与日志清理之间触发在线备份，服务以 `recovery required` 拒绝备份。v1.18.5 保留这一行为，处置方法见[在线备份](operations.md#在线备份)。标签后的 [`2c1bf19`](https://github.com/zhubby/OpenGit/commit/2c1bf19beef833bac64376b028630fef4e804252) 会等待已提交事务清理日志，真实未决日志仍阻止备份。[修复 CI](https://github.com/zhubby/OpenGit/actions/runs/52994804848) 已通过。正式包内的 README 和标签构建的管理员手册仍有旧版基线说明，主线已更新。核对部署版本请使用发布摘要与 `og health --json`。

### 生产验收

[集群升级记录](cluster.md#1185-生产迁移与验收)覆盖停写备份、格式 29 至 35 的实际迁移、16 张表与 707 个文件的核对、16 个仓库的索引重建及正式域名验收。浏览器 15 项通过，私有仓库 HTTPS 克隆、HEAD 比对和对象连通性检查通过。临时令牌已撤销。

正式包中的 PostgreSQL 迁移沿用 60 秒语句时限，在生产重建大索引时触发超时回滚。此次仅离线迁移使用包含 [`44420a4`](https://github.com/zhubby/OpenGit/commit/44420a4761d3962abbfbe7b244b1a2a49c43e632) 修复的程序。常驻服务使用正式标签镜像，未包含主线的迁移与在线备份修复。其他大实例升级前请先阅读[迁移时限和恢复要求](database.md#升级当前实例)。

迁移修复在本机通过格式检查、Core Clippy、81 项 Core 单测、SQLite 账号升级专项和 [110 项 PostgreSQL 回归](../packaging/check-postgres.sh)。[账号升级测试](../tests/scenarios/account_email.rs)核对迁移中语句时限为 15 分钟、提交后回到 60 秒，锁等待始终为 5 秒。

## 2026-12-31 · 1.18.5 本地候选

**RC3 阶段记录。** [五阶段计划](plans/2026-12-31-009-feat-opengit-1-18-stability-plan.md#1185-发布候选与稳定版门禁)的本地候选 RC3 使用 `3c393d899a50b675cfbbffce410706d03632a5e0` 加工作区改动构建。当时还没有独立候选提交或标签。以下报告路径相对于本机 `target/rc-1185/rc3/`，均来自隔离实例。版本字符串和基础提交不能单独标识本次程序。

### 契约与升级回滚

[清单检查](../packaging/check-candidate.py)用同一 protoc 编译基线和工作区，核对 237 个 RPC、两份初始化 SQL、34 步迁移及顺序，保持格式 35。自检拒绝版本不符、架构不符、缺少镜像来源、缺少摘要、描述符变化和历史迁移变化。离线包内的四个程序逐一与实测程序核对，两份协议文件逐一与独立制品核对。错版、缺件和重复路径都会阻断校验。

在 macOS ARM64、SQLite 3.54.1 和 PostgreSQL 17.11 上运行[升级矩阵](../deploy/test-upgrade.py)，四组 108 项通过。Core SHA-256 为 `e958bffa7c874e64fdcf7b864cfac66beed3939238e3063ef2755739d5f11b7a`。`upgrade.json` 记录停写时间、最后确认事件、Git OID、对象摘要、失败注入和回读。下表耗时以秒计，包含小样本回读，不能用来推算生产停机时间。

| 来源 | 引擎 | 检查项 | 停写至验证 | 原生回滚 | 恢复到 SQLite | 恢复到 PostgreSQL |
|---|---|---:|---:|---:|---:|---:|
| 格式 28，`a996bdc` | SQLite | 27 | 4.325 | 2.646 | 0.620 | 1.804 |
| 格式 28，`a996bdc` | PostgreSQL | 28 | 5.245 | 2.463 | 1.270 | 1.819 |
| 格式 33，`6a714a9` | SQLite | 26 | 2.360 | 1.393 | 0.306 | 1.396 |
| 格式 33，`6a714a9` | PostgreSQL | 27 | 3.567 | 1.684 | 1.189 | 1.452 |

四组均核对重复迁移、重启、配套原生回滚、单仓替换、同库与跨库整库恢复、损坏拒绝和恢复后撤权。旧数据最后一次确认写入均为 Release，格式 28 的仓库事件 ID 为 18，格式 33 为 17。

- 格式 28 的旧议题和评论没有附件字段，升级后按空列表读取。格式 33 的旧 PostgreSQL 无法完成附件绑定，在回滚副本核对上传原件，升级后才验证绑定和下载。
- 1.17 PostgreSQL 便携快照遗漏部分附件元数据、个人资料、置顶和布局。须同一停写点保存原生数据库、Core 数据、Web 会话、配置与密钥，在隔离副本试恢复。格式 35 删除历史片段，须提前导出。
- [回滚](deploy.md#1185-升级与回退)必须使用旧程序和配套旧备份。切换后如有新写入，先封存核对。核对账号授权、Git、附件和搜索结果后再恢复入口。

[跨平台恢复](../deploy/test-cross-platform-restore.py)使用同一份由格式 33 升级后生成的快照，在本机 Linux ARM64 原生容器与 AMD64 仿真容器各通过 13 项检查，分别用时 2.389 秒和 4.899 秒。`restore.json` 中两组快照摘要、主分支和主题分支 OID 一致。逐组核对本地访问限制、代次变化、旧令牌拒绝、恢复凭据轮换、角色降级、议题与评论、两个附件、LFS、Release 下载、搜索重建和停服校验。独立主机灾备结果另见[正式放行](#2026-12-31--1185-正式放行)。

### 旧版 Compose 升级与回退

`legacy-compose/compose.json` 记录本机 Linux ARM64 的四组[隔离演练](../deploy/test-compose-upgrade.py)。每组停写后分别复制原生卷、Web 会话、配置和密钥。用一份副本升级至 35，另一份副本用原版本恢复。两份副本均核对旧 Cookie、密码重新登录、Git 克隆 HEAD、实例指纹和原有七条审计事件。最后一笔为 ID 7 的密码登录。原卷摘要未变，临时资源清理完成。

| 起点 | 数据库 | 升级至验证（秒） | 配套副本回滚至验证（秒） |
|---|---|---:|---:|
| 28 | SQLite | 14.414 | 14.540 |
| 28 | PostgreSQL 17.7 | 18.434 | 18.836 |
| 33 | SQLite | 14.463 | 14.670 |
| 33 | PostgreSQL 17.7 | 18.541 | 19.349 |

耗时包含副本复制、离线操作、启动与回读。该组使用回环 HTTPS 客户端验证旧会话，浏览器交互和附件恢复分别见 Web 验收与原生升级矩阵。

### 客户端和服务

Rust release 工作区通过 260 项，4 项按默认配置忽略。格式、严格 Clippy、[1.17 双向协议](../tests/protocol-compat.sh)、Go 绑定重生成和 SDK 真实联调通过。历史 235 个 RPC 保持兼容，旧端缺少两个委托 RPC 时拒绝委托。PostgreSQL 专项在验收服务重启前完成第 1 至 25 项，恢复后在新临时实例完成第 26 至 110 项。核对 `postgres.log` 与 `postgres-resumed.log`，编号连续且每项只运行一个指定测试。

修正就绪索引对超大文本和非 UTF-8 内容漏报覆盖缺口的问题。既有索引需执行 `og search index rebuild --all --wait`。账号侧修复关闭注册时误触发邮件验证、激活 TOTP 后同一步长验证码重放、Web 恢复码长度和保持登录选项。两个密码登录入口共享账号限频。禁用账号、改密或密码重置撤销待完成的登录挑战。待验证注册只有原用户名、邮箱和密码匹配时才能补发邮件。

### Web 与交互

生产构建 `MDwgRZAh0s7Be3PPjD3uH` 通过类型、Lint、双语和探针检查。三视口 fixture 通过 1,050 项，按设计跳过 447 个仅适用于真实环境的用例组合。字体专项通过 36 项。

同一份 Core 和 Web 生产构建在 SQLite 和 PostgreSQL 分别通过 16 套 149 项真实 TLS 验收。两轮都没有跳过、异常或不稳定项，各撤销 5 枚测试令牌，临时数据清理完成。`live-sqlite.json` 和 `live-postgres.json` 记录了程序摘要、Web 构建 ID、探针、版本拒绝和恢复结果。[账号专项](../web/tests/security-live.spec.ts)覆盖注册与补发、密码重置、二次挑战撤销、恢复码和匿名 Git。

首轮浏览器验收使用本机 mdBook 0.4.40。换用 CI 固定的 0.5.4 后，搜索按钮带有 `mdbook-` 前缀，索引改为按需请求带摘要的 JavaScript。旧用例只拦截 JSON，无法稳定模拟延迟。单独阻塞搜索脚本时复现了首次点击丢失。[手册入口](../theme/head.hbs)按按钮 ID 后缀匹配，[管理员用例](../web/tests/admin-live.spec.ts)分别延迟脚本和索引，核对首次点击、输入焦点、中文检索与章节跳转。复测记录见 `handbook-followup/`。

SQLite 慢读专项暂停读取期间产生 8,500 条事件，在恢复读取之前服务端已释放流。收到 `resync_required` 后重新读取 43 页、8,502 条事件，重连返回 200，后续新事件正常到达，取消后活跃流为零。

早期诊断在 1440 × 900、中文、系统未要求减少动效的 Issue 页面记录到一次 React #418。带诊断的 20 次冷启动与键盘流程重放、50 次键盘打开编辑器均未再次触发，原因仍待定位。另行复现了脚本延迟加载时提前展开 Issue 后表单为空的问题。挂载时读取原生展开状态后，已用独立回归验证。诊断报告 `../account/diagnostics.json` 单独留存。

### Linux 资源预算

在 OrbStack 原生 Linux ARM64、Git 2.47.3 上运行[资源测试](../tests/linux-budget.sh)。容器使用 cgroup v2，限制 2 核、2 GiB 内存并禁用交换分区，使用 overlay 文件系统。Core SHA-256 为 `48e1828b8f7fbcf4aa09c9170ced4a4d6129b47c925ffd62632fdd1f2c8dcc49`。

`linux-metadata.log` 记录 SQLite 完整模式 205 毫秒就绪，空闲 300 秒后 RSS 为 5,924 KiB。20 个账号、100 个仓库、10,000 条初始议题和 10 个客户端连续运行 600 秒，共 173,530 次请求，零错误。读、写和合并 p95 分别为 3.87、26.92 和 8.93 毫秒。33 次写入超过 200 毫秒，最大值 469.52 毫秒。重启后逐条核对 17,353 次写入，初始和新增数据均无差异。

`linux-git.log` 记录 1 GiB 仓库推送后，在慢归档仍占用传输名额时完成一次克隆。两端 HEAD 一致，服务进程树峰值 RSS 为 329,996 KiB。取消慢归档后 58.996 毫秒释放传输名额。

`linux-search.log` 记录四仓共 40 万行的索引与增量更新。单仓和跨四仓各查询 40 次，p95 分别为 75.263 和 250.142 毫秒，p99 分别为 80.853 和 259.273 毫秒。增量提交至索引就绪耗时 2,384 毫秒，结束时 RSS 为 41,416 KiB。

### 与 1.18.4 的性能对照

在 macOS ARM64 和 Git 2.56.1 上，按[五轮成对采样](load.md#可重复的双引擎基线)比较 1.18.4 和 RC3。基线 Core 摘要与 Web 构建 ID 见[上一版本记录](#同一构建的双库验收)。默认限频和关闭通用限频各有 20 份独立报告，覆盖两种数据库。40 份报告均为零错误，60 项 p95 对照全部通过。默认限频下，五轮 p95 中位数增加最多的是 PostgreSQL push，增加 4.049 毫秒。关闭限频后是 PostgreSQL fetch，增加 3.302 毫秒。逐次样本、p50、p95、p99 和各轮范围见 `performance/` 下的原始报告、`default.json` 和 `disabled.json`。

Web 使用 SQLite、Node.js 22.22.0、Chromium 158.0.8127.18、回环 HTTPS 和默认限频，三轮成对结果见 `performance/web.log`。七项 p95 中位数均未同时超过基线 30% 和 5 毫秒。候选的仓库、议题和历史接口分别为 4.0、6.7 和 5.0 毫秒，首页首次内容绘制为 88 毫秒，首字节为 50.6 毫秒，SSE 在线送达和重播分别为 507.8 和 9.4 毫秒。每轮 42 条事件与历史一致，取消后活跃流为零。候选 Web 和 Core 独立重启至就绪分别用时 799–815 和 1,160–1,168 毫秒。采样期间有低频的独立长测，无编译或全量浏览器回归。结论只适用于这组本机对照。

### 双库持续负载与事件重播

在 macOS ARM64 上用同一份 Core 和 Web 生产构建，分别启动 SQLite、PostgreSQL 两组临时实例。每种数据库的 Core 混合负载和 Chromium SSE 测试使用独立进程和数据目录。[长测检查](../tests/check-soak.py)读取 `resumed/` 中的四份报告。早期中断的短样本单独保留，未拼接到本次结果。

Core 每库连续运行 7,200 秒，完成 120 次 Git 推送与拉取核对、120 次搜索、1,439 条议题写入和 240 个附件上传下载。每库逐条比对历史与订阅中的 1,560 条事件，末条 ID 为 1,562。停写观察 600 秒后重启，两个实例的主分支 HEAD、全部议题编号与标题、所有附件 SHA-256 均与各自写入记录一致。两库均已清理，汇总见 `closeout/soak-checked.json`。

| 引擎 | 首次 RSS（KiB） | 峰值 RSS（KiB） | 排空后 RSS（KiB） | 文件描述符 | 数据库句柄或连接 | 最后采样（秒） |
|---|---:|---:|---:|---:|---:|---:|
| SQLite | 20,512 | 24,992 | 22,048 | 22 | 5 | 7,800.03 |
| PostgreSQL | 17,008 | 18,512 | 17,168 | 32 | 4 | 7,800.09 |

每库共采样 131 次。SQLite 统计 Core 打开的 `meta.db` 文件，PostgreSQL 统计当前数据库除采样连接外的会话。文件描述符和数据库句柄或连接数全程稳定。两库 RSS 均从峰值回落，排空时仍略高于首次采样。各采样点的临时目录占用、活跃流和排队或运行中的平台任务均为零。分钟级采样无法排除采样间隔内的短时峰值。

浏览器通过 HTTPS 按默认限频运行，SQLite 运行 7,220.43 秒，PostgreSQL 运行 7,253.50 秒。每库完成 119 轮，每轮在线接收六条评论，断开后再写一条并从上次游标重播。每库的 714 条实时事件和 119 条重播事件与历史 ID 逐一一致，代次未变，末条 ID 为 912。每次取消后上游流均回到零，每库撤销五枚测试令牌并清理临时实例。此项验证周期性重连，单次连接约一分钟。

### 离线安装与隔离部署

两种架构分别通过[部署检查](../packaging/check-deploy.sh)和[八步稳定性回归](../deploy/test-compose-stability.sh)。SQLite 和 PostgreSQL 17.7 TLS 都验证了首次激活、备份摘要、移除引导凭据、SSH 主机密钥不变、格式 35 与停服校验。中断数据库时 Web 存活为 200、就绪为 503。仅重启数据库后就绪恢复，Core 容器和重启计数不变，仓库仍只有一个。按整秒采样，ARM64 在同一秒内恢复，AMD64 跨一秒。另以 SQLite 验证重复迁移、新目录整库恢复、账号与仓库回读和损坏清单拒绝。日志为 `deploy-{arm64,amd64}.log`、`compose-{arm64,amd64}.log`。

Linux ARM64 原生和 AMD64 仿真各用独立的 [Compose 项目](../deploy/test-compose-https.sh)启动离线包中的部署模板。每包 61 项 SHA-256 校验通过，双架构的独立协议文件一致。两组均通过本机 nginx HTTPS、私有 CA 校验、Secure 与 HttpOnly 会话、无 CSRF 证明时拒绝写入、Git HTTPS 与 SSH 双向读写。重启 Web 和导入进程后，原会话可用、工作进程可响应、重复提交只产生一条议题、附件字节相同，SSE 从事件 8 续读 9。指定不兼容的 Core 版本时存活返回 200、就绪返回 503，恢复配置后就绪返回 200。详见 `https-packaged-arm64.log` 和 `https-packaged-amd64.log`。

Web 镜像分别构建，ARM64 的构建 ID 为 `RaMJH6XbRT2_gLzNuHJZi`，AMD64 为 `teCuoZT2VHmrkcvNX96v6`。首次 ARM64 构建时 npm 跳过了下载失败的可选原生依赖，导致 CSS 编译失败。[Dockerfile](../web/Dockerfile) 在安装层加载 lightningcss 和 Tailwind Oxide，失败时完整重试一次。双架构复建均通过。锁文件审计的两项中等风险来自开发工具依赖 `minimatch` 和 `@isaacs/nonrecursive-glob-match`，运行镜像的依赖目录均未包含这两个包。`npm audit --omit=dev` 报告零项。保留当前锁文件，后续更新开发工具依赖时复核。

本机一次性 kind 集群使用 Kubernetes 1.28.13、Linux ARM64、SQLite、ClusterIP 与端口转发后的回环 HTTPS。`kind-check/summary.json` 的 17 项检查全部通过。Core Chart 0.6.2、Web Chart 0.2.1 均通过严格检查和实际安装。首次激活后移除引导密钥，拒绝重复激活。停掉 Core 时 Web 存活为 200、就绪为 503。Core 恢复用时 8 秒，Web 独立重启用时 7 秒。重建后会话、PVC、实例指纹、SSH 主机密钥、仓库、议题、Git HEAD 和三条事件逐项一致。临时集群和凭据已清理。

宿主机通过端口转发使用 `og --ca`。若从 Pod 内访问私有 CA 签发的管理接口，需挂载相应 CA，本轮使用 `SSL_CERT_FILE=/tls/ca.crt` 验证。仅有服务端证书和私钥的 TLS Secret 不提供此文件。未验证生产 Ingress、外部集群或多副本。

### 复验方法

在含两个历史提交的源码根目录准备 release 程序、PostgreSQL 本机工具和[测试依赖](load.md)。将报告写入新目录，避免覆盖既有证据。首次运行使用 `--build-legacy`，复用已校验的历史二进制时去掉该选项。

```sh
reports=$(mktemp -d)
python3 packaging/check-candidate.py --self-test
python3 -B deploy/test-upgrade.py --bin target/release --legacy "$reports/legacy" \
  --build-legacy --output "$reports/upgrade.json"
bash tests/protocol-compat.sh --release
sh packaging/check-postgres.sh --release
(cd web && npm run build && npm run test:integration:p05 -- --skip-build && \
  npm run test:integration:local -- --skip-build --postgres)
```

[Compose 回滚](../deploy/test-compose-upgrade.py)使用同架构的本地镜像。先按提交构建两套旧版 Core 与 Web，给镜像写入对应版本及完整提交的 OCI 标签。再将环境变量分别设为这两套镜像、候选镜像和 PostgreSQL 17 镜像。程序在临时项目使用独立卷和回环 HTTPS 端口，需要 Docker Compose、nginx、Git 和 OpenSSL。

```sh
python3 -B deploy/test-compose-upgrade.py \
  --core28 "$CORE28" --web28 "$WEB28" --core33 "$CORE33" --web33 "$WEB33" \
  --core35 "$CORE35" --web35 "$WEB35" --postgres "$PG17" \
  --output "$reports/compose-upgrade.json"
```

### 候选制品与复核

本机原生清单为 `native.json`，Linux 的两份清单位于 `dist/candidate-arm64.json` 和 `dist/candidate-amd64.json`。按 `source` 核对源码输入，按 `binaries` 和各镜像的 `id` 定位实际程序。两份清单各关联一个离线包、一个 Core 镜像归档和两份独立协议文件。`dist/SHA256SUMS` 包含这六个文件及两份 Linux 清单。Web 与导入镜像保留在本机，重建方法见[准备镜像](deploy.md#准备镜像)。

手册定稿后单独构建带 `rc3-handbook-fix` 标记的 Web 镜像。与原始回归镜像对照时，要求除手册以外的应用层摘要和 Web 构建 ID 一致。逐文件核对手册摘要，再经 HTTPS 验证匿名访问跳转、管理员访问、禁止共享缓存及验收章节的完整字节。原镜像的升级与 Helm 验收记录保留原摘要。`closeout/` 保留首次打包记录，最终手册、HTTPS 及制品复核结果保存在 `handbook-followup/`。

### 远端基线与放行边界

[1.18.4 基线 CI](https://github.com/zhubby/OpenGit/actions/runs/52944240975)失败。两个 Linux 任务在原生镜像验收步骤退出，公开注解仅给出退出码 1。原流程缺少 Compose 需要的 Web 镜像，候选已在两架构显式构建并传入。Web 安装浏览器运行 1,377 秒后触及任务 25 分钟上限，真实集成未运行。现将系统依赖与浏览器分开安装，下载限时并最多重试一次。以上改动随后通过了正式提交的远端 CI。

**RC3 当时暂缓放行。** 本地清单标记 `dirty=true`，不能用于发布。本机 AMD64 使用仿真，跨平台恢复仍共享物理主机。后续干净提交、原生双架构 CI 与独立主机恢复结果见[正式放行](#2026-12-31--1185-正式放行)。本地候选阶段未推送标签、发布镜像或变更常驻环境。

## 2026-12-31 · 1.18.4 交互与可操作性

[四阶段范围和复跑入口](plans/2026-12-31-009-feat-opengit-1-18-stability-plan.md#1184-交互与可操作性)对应 `main` 的 `e9ad9d5` 加本地工作区。使用 macOS ARM64、Node.js 22.22.0、Next.js 15.5.31 生产构建、Chromium、临时 gRPC TLS 和 HTTPS Web。Core 分别使用 SQLite 和 PostgreSQL 17，后一种模式只监听当前测试私有目录的 Unix 套接字。Web 会话和游标使用每轮独立的 SQLite。没有修改常驻环境。

### 同一构建的双库验收

Web 生产构建 ID 为 `mFggJBwaZxU8Uo8wTJoaB`，Core 二进制 SHA-256 为 `e1674ffcd40afa20a100d6a2f252a88b01307fbcf9c05015615823249de6e96b`。两份报告均确认 HTTPS、安全 Cookie、存活与就绪探针、拒绝不兼容版本和兼容性恢复通过。报告目录相对于本机 `web/playwright-report/`，结果文件为 `summary.json`。

| Core 数据库 | 套件 | 通过 | 跳过 / 失败 / 不稳定 | 撤销临时令牌 | 清理 | 报告目录 |
| --- | ---: | ---: | --- | ---: | --- | --- |
| SQLite 3.54.1 | 15 | 145 | 0 / 0 / 0 | 5 | 完成 | `integration-local-2026-12-31T09-35-29-849Z` |
| PostgreSQL 17 | 15 | 145 | 0 / 0 / 0 | 5 | 完成 | `integration-local-2026-12-31T09-35-27-300Z` |

三视口 fixture 通过 1,050 项。该模式跳过 435 项仅限真实服务的测试，即 145 项乘以三个视口。真实套件由隔离运行器分别在两种数据库上执行，键盘矩阵在套件内部切换视口、语言与动效。

SQLite 另测真实 TCP 慢读。暂停读取后累计生成 6,000 条事件，恢复读取前上游流已释放。客户端收到 `resync_required`，读取 31 页共 6,002 条快照事件，重新订阅返回 200 并收到新事件，取消后活跃流为 0。慢读场景耗时 23.64 秒，仅在隔离负载期间关闭请求限频，性能对照另用默认限频。

### 本地检查和故障注入

- Rust 格式、严格 Clippy 及工作区测试通过。默认执行 258 项，忽略 4 项，其中 1.17 双向协议矩阵单独执行通过。另三项为大仓库、元数据和索引负载，本轮未重跑。Go SDK 单测和与本轮 Core 二进制的回环联调通过，核对了请求标识、身份、能力、回执及 Raw 流。Web 类型、Lint、17 个领域共 1,751 条双语消息、生产构建和 9 项探针回归通过。
- 账号邮箱冲突返回 409，页面、响应体和响应头中的请求 ID 一致，复制后读取剪贴板核对。停止临时 Core 时 Web 存活探针为 200，就绪探针为 503。重启后就绪恢复 200，重新读取仓库目录成功。会话到期后受保护列表清空，出现重新登录入口。
- 浏览器拦截测试分开模拟请求未送达、服务端成功后丢响应、限流及首次下载中断。邮箱更新、组织资料修改、Issue 和评论创建、Release 创建、附件上传和删除均检查实际保存结果。Release 同名同大小但末字节不同的文件不能确认为已有附件，保留草稿后不会发布。Git 提交遇到限流后复用上传引用，分支创建和文件上传各一次。
- 双会话编辑 Issue，另一会话先保存，本地收到 409 后保留草稿。读回当前版本再保存，版本总计递增两次，附件仅绑定一份，SHA-256 与下载字节一致。通知首页保留 50 条，续页首次注入 503、1 秒等待和 96 字符请求 ID（`nnnn…nnnn`），重试后逐项对照真实响应的事件 ID。合并队列取消响应丢失时回读为空，MR 保持打开，未显示合并成功。
- 每个数据库执行 320×640、390×844、1440×900 与中英双语、正常及减少动效的 12 种组合。用键盘完成登录方式切换、个人设置弹窗退出和回焦、Issue 编辑冲突恢复、选择附件和通知翻页。文件选择由浏览器自动化向文件对话框提供测试文件。
- 首轮发现窄屏仓库导航换行、长附件名溢出和过期提示被跳转抢先，已调整布局和会话失效处理。曾出现一次 React #418，原记录缺少页面路径，单独重复 12 次未复现。键盘用例现等待首页仓库区可见并通过账户菜单导航，同时保留页面路径与异常断言。后续又发现手册搜索索引尚未就绪时首次点击失效和编辑标签时颜色回退。手册测试主动延迟索引响应，标签测试核对文本框、取色器和服务端存储值。
- 组织资料保存后丢失响应，回读页面时曾出现随机图标按钮已启用但首次操作无效。现在等客户端事件处理就绪后才开放资料与通知设置，回归覆盖重新读取后更换图标、保存和刷新核对。

### Web 性能复测

在同一台主机上，使用相同 Core、SQLite、默认限频、HTTPS 和 Chromium 158.0.8127.18。将 1.18.3 基线 `e9ad9d5` 的生产构建 `LrmFG4psdMdE2nzSdgOXr` 与上述候选构建交替运行各三轮。表中为三轮 p95 的中位数，单位为毫秒。上限为基线加上 5 毫秒与基线 30% 中的较大值。[性能检查脚本](../web/scripts/check-performance.mjs)验证七项均通过。

| 指标 | 每轮采样 | 1.18.3 | 1.18.4 | 上限 |
| --- | ---: | ---: | ---: | ---: |
| 仓库读取 | 100 | 5.7 | 5.9 | 10.7 |
| Issue 含首屏评论 | 100 | 9.5 | 9.2 | 14.5 |
| 事件历史 | 100 | 7.5 | 7.5 | 12.5 |
| 首页首次内容绘制 | 20 | 112 | 112 | 145.6 |
| 首页首字节 | 20 | 65.9 | 64.3 | 85.67 |
| 写入至 SSE 推送 | 20 | 507.7 | 507.9 | 660.01 |
| SSE 断线重播 | 20 | 8.7 | 8.9 | 13.7 |

每轮核对 20 条实时事件、20 条断线重播和 Web、Core 各重启一次后的两条重播，共 42 条。重新读取历史时，代次与末条 ID 均与客户端确认位置一致，取消后活跃流为 0。候选第三轮的 `epoch` 为 `125f029512544d51ae6dc3d95b4c7491`，末条 ID 为 `121`。候选三轮中，Web 重启至就绪为 934.8–950.8 毫秒，就绪后重播为 17.7–18.8 毫秒。Core 分别为 1,124.3–1,133.2 毫秒和 11.6–11.9 毫秒。六份脱敏报告留在本机 `target/perf-1184/` 下的 `base1.json` 至 `base3.json` 和 `candidate1.json` 至 `candidate3.json`，门禁输出为 `performance-gate.log`。

本轮仅覆盖本机隔离环境。远端 CI、生产部署、公网 Ingress、多 Web 副本、跨主机恢复、外部对象存储和实体设备辅助功能需另行验证。

## 2026-12-31 · 1.18.1 Protocol 本地验收

[协议矩阵](protocol-matrix.md)使用 1.17 自托管验收后的源码提交 `6a714a9`。本次未打版本标签，未运行远端 CI 或部署。

- 描述符重建比对一致。保留基线 235 个 RPC，当前 237 个。字段号复用、整数符号变化和流方向变化的负例通过。两代 og、Git 适配器和服务在本机 SQLite 实例双向完成协作流程。两个新增委托 RPC 在旧服务均返回 `UNIMPLEMENTED`。
- Rust 工作区 257 项通过。默认忽略的 3 项中，双向兼容场景由独立脚本执行并通过，另两项负载基准未运行。格式、工作区检查、严格 Clippy、release 构建和 actionlint 通过。
- Go 绑定重新生成检查、SDK 单测和真实 Rust 服务回环联调通过，覆盖元数据、身份、能力、操作回执和 Raw 流。Web 类型、Lint、双语词典、生产构建及 39 项定向回归通过。
- 隔离的 SQLite、gRPC TLS、HTTPS Web 和 Chromium 通过 14 套 122 项，跳过、异常、flaky 均为零。验证建仓幂等冲突、项目续页、会话、权限和事件恢复。报告 `integration-local-2026-12-30T23-53-36-415Z/summary.json` 确认撤销 5 枚临时令牌，清理完成。
- 暂停读取 TCP 响应后累计生成 5500 条事件，恢复读取前上游流已释放。收到 `resync_required` 后读取 28 页、5502 条快照事件，重连返回 200 并收到新事件，取消后活跃流为零。只在隔离负载阶段关闭请求限频。

## 2026-12-21 · 仓库 Webhook 与后台投递

1.7 开发版格式 17。配置、验签、网络及恢复步骤见 [Webhook 指南](webhooks.md)。路径规则专项见下方路径权限回归。平台任务类型使用统一的 `领域.动作` 命名，仓库导入使用 `repository.import`。

## 2026-12-21 · 路径级权限

- SQLite 真实 gRPC 场景覆盖 allow/deny 并存、显式 deny 优先、相似路径边界和混合文件提交原子失败，2 项通过。
- 路径规则存储在格式 16 追加，格式 17 重建唯一键以允许 allow/deny 并存，旧实例迁移保留已有规则。
- 平台任务类型统一为 `领域.动作`，仓库导入使用 `repository.import`。旧数据库任务不做自动改名迁移。
- 含路径规则的仓库暂拒绝完整 Git fetch 与 tar 归档，避免对象包和归档流绕过路径过滤。代码文件、目录、日志、差异、搜索、版本比较、文件提交、引用变更、cherry-pick 和推送均在业务边界复核路径规则。

- 本地 Rust 项目 131 项通过，默认忽略的元数据负载 1 项未执行。格式、严格 Clippy、release 构建和离线包独立 Protobuf 展开编译通过。
- 真实进程验证管理员和受限身份、版本冲突、事件过滤、真实 Git 推送、HTTP 503 后重启续投、投递 ID 和签名、密钥轮换、启停删除、仓库转移与软删除撤销。SQLite 单元测试核对 2、10、30 秒的退避时间、四次失败后结束、重复确认和清理 20 条以外的已结束记录。
- 临时 PostgreSQL 17.11 运行 Webhook 专项 5 项全部通过。配合 SQLite 用例覆盖同引擎及双向跨引擎恢复，核对备份排除卷密钥与明文签名密钥、恢复后停用并清除投递记录、重新设密及新代次签名。未运行其余 PostgreSQL 场景。
- Web 类型、Lint、双语词典、生产构建通过。并行更新分支菜单期间，一次回归仍按旧链接定位导致超时。使用页面和测试一致的隔离副本复跑十二套真实 TLS 验收，97 项全部通过，零跳过、零异常、零 flaky。回读 `web/playwright-report/integration-local-2026-12-21T08-31-39-784Z/summary.json` 确认撤销 4 枚临时令牌且清理完成。
- 英文仓库设置创建默认推送订阅，真实 Git 推送后本机 HTTPS 接收器核对仓库、引用、投递 ID 和 HMAC-SHA256，返回 HTTP 204，刷新页面显示成功。320 像素中文表单验证事件选择、保存、启停、删除和密钥不回显，另测越权、CSRF 与旧版本拒绝。
- 本地接收器使用回环 HTTP 和临时私有 CA 签发的 HTTPS 证书。未向公网、真实 CI 或常驻集群投递，未部署本批改动。

## 2026-12-21 · GitHub 与 GitLab 导入

1.7 开发版使用格式 14，新增的个人来源凭证、导入任务与分页位置由 Web 另行保存。操作步骤和数据范围见[仓库导入](imports.md)。

- 本地 Rust 项目通过 126 项，默认忽略独立元数据负载 1 项。格式与 Clippy 严格检查通过。PostgreSQL 17 的 83 项回归通过，包含导入授权、TLS Git 与 LFS、无快照评审分页、恢复和跨引擎用例。
- Web 生产构建、类型、lint、双语键、探针回归通过。隔离的提交内容运行 fixture 时通过 354 项，3 个视口按设计跳过仅真实服务运行的用例。独立真实 TLS 套件通过 95 项，零跳过。新增导入场景单独执行，不计入这 95 项。
- 隔离 HTTPS 自建 GitLab 模拟源以临时 Token 验证 Git HTTP 后端、GitBeaker 和真实 OpenGit。核对 4 条引用、仅在旧版本存在的 512 字节 LFS 对象、7 条历史映射、3 项排除记录、历史阶段断点恢复和凭证替换删除。Octokit 测试使用模拟 HTTP 响应，覆盖分页、限流、PR 去重、评审过滤和项目 ID 变化。
- 公开 GitHub 与 GitLab 样本在开发机通过预检及 Git 完整性检查。真实第三方私有项目和大规模迁移未验收。集群外网请求先前超时，按用户指示跳过，未改网络策略或代理。集群内检查另见[集群记录](cluster.md)。

## Web 中英双语、本人偏好与异步字体

2026-12-20 实现请求级 `en`/`zh-CN`，默认按浏览器协商，本人设置支持 auto/en/zh-CN。格式 14 追加语言表，整库与双向跨引擎快照包含偏好，单仓恢复保持当前设置。公开资料不暴露偏好。两个只接受当前身份的 RPC 和 BFF 维持认证、受限令牌、同源及 CSRF 边界。

本地验证已完成以下检查。

- `cargo test --locked` 全部通过，journeys 98 通过、1 项既有忽略，其余进程、原生 Git、CLI 和文档测试通过。`cargo fmt --all -- --check` 与全部 Rust 包的 all-targets/all-features Clippy 无告警，当前 release binaries 构建成功。
- `packaging/check-postgres.sh` 79 项全部通过，覆盖本人权限、格式升级与失败重试、整库、单仓和 SQLite/PostgreSQL 双向恢复。使用临时 PostgreSQL 17，结束清理自身数据。
- Web 类型、Lint、生产构建、574 条 ICU 消息与 11 个领域同键/参数检查通过。检查器反例和语言解析通过，具体 q=0 排除、未支持脚本和繁体回落有回归。PostCSS 同主版本覆盖到 8.5.35 后 `npm audit` 为零告警，Linux Node 22 干净安装通过。
- 普通浏览器回归 267 项通过，171 项真实 opt-in 在 fixture 模式按预期跳过。21 个页面的中英文、metadata、首屏/hydration、用户原文、320/390/1440px 布局均覆盖。单独真实 TLS runner 七套 57 项全部通过，零跳过、零 unexpected、零 flaky，报告位于 `web/playwright-report/integration-local-2026-12-20T01-17-39-993Z/summary.json`。包含原 51 项、六项新偏好、真实故障保留草稿与重试、双上下文账号隔离和 Web 重启。四枚临时令牌全部撤销，一次性目录与服务已清理。
- 字体独立 26 项全部通过，覆盖 Chromium/Firefox/WebKit、390px DPR2、320px，延迟/失败可操作、真实 UI/mono 字体加载、95 个 ASCII 半宽、中文/全角双宽、制表符与原文选区。另以临时 Chromium 扩展验证原生 100/125/150/200% zoom，实际 DPR 为 1/1.25/1.5/2、CSS 视口宽为 1440/1152/960/720，页面无额外横向溢出，源码区域可横滚。
- 首次 macOS Chromium 代表路由 CLS 为 0.00121，DPR2 为 0.00045，320px 为 0.00080。Firefox/WebKit 不提供本测试使用的 layout-shift 观察能力，因此没有其 CLS 通过结论。三引擎布局缩放、截图和交互均通过，Firefox/WebKit 原生页面 zoom 及系统剪贴板写入未验。
- 固定 Fusion Pixel 2026.11.10 和 Python 3.11.18/fonttools 4.51.0/Brotli 1.0.9，三次完整生成及不同 PYTHONHASHSEED 摘要一致。42 个摘要命名 WOFF2 保留 UI 38213、mono 37939 个源字符，UI 总计 849180 bytes、mono 842996 bytes。普通构建不生成或联网下载字体。最终 Linux 代表仓库页冷加载和延迟重载共记录桌面 10 次字体响应、631632 bytes，小屏 8 次、515576 bytes，按 URL 去重分别为 5 个分片 315816 bytes、4 个分片 257788 bytes。这是特定页面内容及测试响应体积，不代表所有页面或网络压缩后的统一首屏预算。
- AMD64 Web 镜像构建成功，以 UID/GID 1001、只读根目录启动，实际 HTTP 检查中英文初始 HTML 与 UI/mono 字体 SHA-256 通过。九类探针、Helm 渲染、验收脚本安全回归及 actionlint 通过。

首次 [CI](https://github.com/zhubby/OpenGit/actions/runs/50564667616) 的 Linux AMD64、ARM64 和 57 项真实 TLS 验收通过，但 Web 字体专项在 Linux 320px 检出 CLS 0.14014，超过 0.1。诊断确认系统回退字体让仓库操作栏第三个按钮换至第二行，Fusion 加载后收回一行，使后续内容移动 48px。修正缩小 370px 以下该栏的水平内边距和间距，并把首页品牌设为 24px，保留完整标签、图标、按钮高度和正常换行。专项加入实际冷缓存及人为延迟字体后的两次 CLS 观测，附位移来源矩形，原门槛保持 0.1。最终生产构建在 macOS 与 Linux AMD64 Ubuntu 24 的 DejaVu Sans 回退环境各 26 项全部通过，零跳过、零失败、零 flaky。Linux Chromium 桌面冷缓存/延迟 CLS 为 0.02583/0.00455，390px DPR2 为 0.00766/0.00090，320px 为 0.01408/0.00150，均小于 0.1。受控延迟确认放行前 Fusion 加载数为零、放行后确实生效。页面回归再次为 267 项通过、171 项预期 opt-in 跳过。[修正提交 CI](https://github.com/zhubby/OpenGit/actions/runs/50567049900) 的 Web、Linux AMD64、ARM64 和完整真实 TLS job 均成功。

补充六项 Chromium 验收在 320/1440px 证明明确字体 HTTP 404 后文字、搜索和导航可用，HTML/脚本已加载后离线仍可使用本地搜索和 Watch 操作。真实七行源码逐行核对行号、Range y 坐标、24px 行高和完整选区，换字前后保持一致。临时服务均已清理。这些结果不代表离线页面联网导航能力。

实际时间展示与 Admin 格式函数额外通过 32 项中英精确值断言。生产语言表单在受控 PATCH 的成功和失败响应下，真实双击及待定期间连续五次点击均只有一次请求，控件禁用、草稿与当前 URL 保持。此项仅验证客户端交互，真实持久化以完整 TLS 及集群验收为依据。

常驻集群已部署格式 14 和修正后的 Web，实际 Tailscale HTTPS 验收为 12 组双语/字体、6 组 Admin、9 项 P0 全部通过。原会话、PVC/Secret/数据库/端口/主机密钥和两个原令牌均保留，临时账号已禁用、仓库软删除、验收令牌已撤销。在线备份独立实际恢复和升级前停写配套备份的证据层级、镜像摘要及恢复约束见[集群交付](cluster.md#中英双语个人偏好与-fusion-pixel-部署)。

新增 CI 使用独立字体配置，并新增复用已测 AMD64 离线包的完整真实 TLS job，发布依赖该 job。CI 与常驻集群分别完成实际回读，真实 TLS job 再次 57 项通过、零跳过。此次没有重跑真实慢读暂停 TCP 专项或长时间压力，已有故障证据仍独立保留。Context7 本轮返回月度配额耗尽，依项目现有 API、已安装依赖与实际构建测试验证。

## Admin 权限与真实数据验证

2026-12-20 补齐实例管理员的菜单、页面和只读 BFF 门禁。真实健康数据来自 Stats 与 GetMonitoring，动作审计来自 Audit。固定白名单投影省略原始详情，计数和游标保留整数精度，撤权后的既有 Web 会话由实时 Profile 和后端逐次授权拒绝。

完整临时 TLS 实例六套共 51 项全部通过，零 skipped、unexpected 和 flaky，用时约 2.6 分钟。新增八项包括匿名/普通/仓库管理员拒绝、初始管理员真实数据对比、1440/390/320px 页面与分页、实时新增审计、非法参数、旧管理员页面在撤权后点击审计入口被拒绝、会话恢复和普通注册防提权。其余认证、仓库、通知和 SSE 故障套件同步复验。报告位于 `web/playwright-report/integration-local-2026-12-20T00-04-40-682Z/summary.json`，本轮一次性服务、令牌和数据库均已清理，默认集群保持独立。

本地类型检查、Lint、生产构建、九类探针故障和 Helm 安全回归通过。三视口 fixture/协议回归共 96 项通过，153 项 live opt-in 跳过不计作真实验收。两个新增投影测试分别在三个项目执行。Context7 本轮返回月度配额耗尽，沿用项目已有 Next/gRPC/Playwright API 并执行真实回归。默认集群最终 Web revision 6 的七组真实 Admin 验收也已通过，证据位于 `web/playwright-report/cluster-admin-270633f/summary.json`。真实健康与 CLI 比对、升级前会话保留、三视口分页、普通用户拒绝均通过，资源基线不变。部署摘要、清理及未覆盖边界见[集群指南](cluster.md#admin-权限与真实数据部署)。

## 通知铃铛集群交付

2026-12-20 将 Web 源码 `3f1f8660c931e0ac10790aa2c6f908be0aaeae72` 部署到默认集群。通知入口位于顶部右侧铃铛，首页摘要保留。本地类型检查、Lint、生产构建及三视口 90 项 fixture 回归通过，129 项真实环境 opt-in 不计入通过数。[该提交的 Web CI](https://github.com/zhubby/OpenGit/actions/runs/50549061182) 同样通过。

实际 Tailscale 地址的七组验收全部通过，覆盖旧会话保留、1440/390/320 像素的铃铛位置与键盘跳转、真实通知已读后计数更新及刷新持久化、打开来源后角标清零、新通知可见性刷新。脱敏记录位于 `web/playwright-report/cluster-bell-3f1f866/`。运行时 imageID 与固定摘要一致，Web revision 4 探针健康，后端、数据库 Pod、PVC、Service 和 Secret 身份未变，格式仍为 13。临时账号已禁用并撤销其令牌，临时仓库软删除并保留七天。未重跑完整 43 项套件或长时压力，部署与恢复边界见[集群指南](cluster.md)。

## 账号密码集群交付

2026-12-20 提交并推送 `b4beab9ddb69f2cbc9a03bab1af54c2ffe78af7a`，其 [CI](https://github.com/zhubby/OpenGit/actions/runs/50518616086) 的 Web、Linux AMD64 和 ARM64 全部通过。默认集群 `codehub-release/opengit` 已更新同一提交的后端和 Web 固定摘要，格式 12 → 13。先做停写一致性备份，保留原 PostgreSQL、三个 PVC、Secret、两枚原管理员令牌、SSH 主机密钥、卷身份与升级前 Web 会话。详细镜像与恢复边界见[集群指南](cluster.md)。

- 真实 Tailscale 入口的七组认证验收全部通过，覆盖默认管理员、普通注册、320 像素布局、退出重登、双会话改密撤权、CSRF 和旧 Token，证据为 `web/playwright-report/cluster-auth-b4beab9/summary.json`。
- 基础 P0 九项全部通过，零 skipped、unexpected 和 flaky，用时 14.95 秒，证据为 `web/playwright-report/cluster-p0-b4beab9/summary.json`。未在常驻集群运行高风险全局故障或长时压力。
- 验收账号已禁用、全部测试令牌撤销、临时仓库软删除并保留七天，原 Token ID 不变。默认管理员密码按要求保持 `opengit`，未强制换密。没有删除用户的产品接口，临时账号的禁用记录和密码摘要仍存在。
- 修复离线包遗漏的认证和集群文档，校验全部文件摘要与 120 个相对链接，零缺失。该次本地链接检查借用 macOS release 二进制，不计作 Linux 验收，两个 Linux 原生包以本次 CI 为准。

## 账号密码与初始管理员验证

2026-12-20 在 macOS ARM64 验证格式 13 的账号密码实现。后端使用 ring PBKDF2-HMAC-SHA256、独立随机盐和 600000 次迭代，功能与边界见[认证说明](auth.md)。本轮未修改常驻集群、管理员 Token 或原数据，也未提交或推送。

- `cargo test --locked -- --test-threads=2` 通过 94 项真实进程测试及 15 项单元测试。默认忽略的元数据负载仍未执行，不将它计入通过数。新增 7 项覆盖默认管理员、无 bootstrap 启动、同名旧身份不提权、密码独立盐、普通注册、重复及并发、改密与令牌撤销、禁用、重启、限流和整库恢复。
- PostgreSQL 17 运行 `packaging/check-postgres.sh` 的 74 个场景全部通过。包括新增的五项 PostgreSQL 认证场景，以及 SQLite → PostgreSQL、PostgreSQL → SQLite 两个方向的密码恢复，临时数据库和服务已清理。
- 完整 Rust 回归发现新初始管理员影响恢复 Token 的接收账号，已按初始化标记优先选取原有管理员，恢复、LFS、项目、协作历史及在线备份复验通过。一次并发编译时的 Webhook 子进程路径失败，独立复测及最终项目复跑均通过。
- Web 的类型检查、零警告 Lint、生产构建、三视口 fixture 90 项及九类探针故障通过。fixture 模式的 129 项 live opt-in 按预期跳过，真实功能结果单独核对。
- 最终完整 TLS runner 的五套真实 Web 验收 43 项全部通过，零 skipped、unexpected 与 flaky，用时约 2.5 分钟。新增五项涵盖初始管理员浏览器登录、320 像素注册与重登、普通角色、非法字段与超长密码、跨会话改密撤权及 CSRF。注册页改为水合完成后启用表单，测试等待路由切换完成，并核对首页显示真实账号。脱敏证据位于 `web/playwright-report/integration-local-2026-12-19T17-22-32-777Z/summary.json`，四个临时验收令牌撤销成功，全部自有服务、账号数据、证书和临时配置已清理。
- `cargo fmt --all -- --check`、严格 Clippy 和 `git diff --check` 通过。Context7 文档刷新因月配额耗尽不可用，密码 API 按已安装 ring 0.17.14 的文档与源码核对。

## 默认集群与 Tailscale 验收

当前部署使用 `codehub-release` 的 `opengit` 命名空间。集群编号、访问地址、镜像摘要、NodePort、恢复和本机清理边界见[默认集群环境](cluster.md)。已部署 CI 提交 `53e19d5`，保留既有 PostgreSQL、原始应用与数据库 PVC、管理员令牌及 SSH 主机密钥。最终 P0 真实验收通过 9 项，零跳过，用时 16.4 秒，全部走实际 Tailscale HTTPS 地址。另通过 Web Pod 会话/游标持久化、运行权限、后端约 7.7 秒恢复及 Git HTTPS/SSH 鉴权克隆验收。

脱敏记录保存在 `web/playwright-report/cluster-default-53e19d5/`。本机旧服务、专用卷和临时测试密钥已删除。该结果未覆盖另一台 Tailnet 设备或长时压力测试，也没有在常驻集群注入全局事件代次与容量故障。

## 1.7.0-dev 本地开发验证

macOS ARM64 上常规进程测试 85 项、单元测试 15 项和 PostgreSQL 17 与跨库恢复场景 67 项通过，另单独执行[负载用例](load.md)。格式、macOS 和 Linux ARM64 严格 Clippy、文档与 release 构建通过。重复挂载、事件锁超时和归档兼容性回归见[审查记录](review.md)。

- 128 MiB 冻结副本在复制期间允许创建新发布，备份中的发布元数据与 Git 标签均保持在冻结点。核对撤权阻止发布、外置副本独立 inode、重启清理和跨库恢复。
- 另外用离线包实际上传 128 MiB 随机附件。SQLite、PostgreSQL 各执行一次在线备份，耗时 1.24 和 1.25 秒。在外置暂存目录出现后创建工单，分别在 8.7 和 14.4 毫秒后成功，均早于快照发布。从两份快照分别恢复到新 SQLite 实例，核对旧工单存在、新工单不在，下载附件的 SHA-256 与源一致。该计时只代表本机单次采样。
- 离线包解压校验 42 个文件和 112 个本地链接。独立协议重编译与描述符一致，共 161 个 RPC，1.3.0 至 1.6.1 既有声明保持不变。SQLite 和 PostgreSQL 从 1.6.0 经 1.6.1 升级到开发版格式 12，三个客户端能读取原评论，单仓预演、替换、其他仓库写入保留、编号防重用与 GC 通过。合并队列退避在服务重启后保留，取消和成功合并会清理退避记录。
- Linux ARM64 本地容器验证无 Git 的非特权启动、SIGTERM、停服核验和 Compose 双库激活、备份、重建与 TLS。PostgreSQL 16 镜像使用 AMD64 模拟。通过 actionlint、Compose 配置、Helm 严格检查和模板渲染，未连接真实集群。
- promtool 校验文本，实际 OpenTelemetry Collector 连续两次接收 OTLP 指标。restic 0.20.0 本地目录与回环 S3 恢复均通过，核对错误口令、实例隔离、保留预演、模拟部分上传、全库读取和重启后查询。rclone 尝试移除非空前缀时记录了目录非空提示，归档列表与完整性校验均符合预期。未接入外部 S3 或生产采集系统。

### Web 真实 P0 纵向链路（首次九项）

2026-12-19 在 macOS ARM64 执行 `cd web && npm run test:integration:local`，默认入口先通过 `cargo build --locked --release --bins` 与 Next.js 15.5.31 生产构建，再启动回环 TLS OpenGit、独立 SQLite、生产 Web 与 HTTPS 反代。gRPC 校验临时 CA 和 `localhost` 主机名，生产 Cookie 保留 Secure 属性。Chromium 仅对本次临时 Web 证书启用测试证书豁免，没有关闭 gRPC 证书验证。

入口使用独立 `OPENGIT_CONFIG_DIR` 激活一次性 `alice`，签发有效期一小时的个人令牌，创建 `alice/web-p0`、`main`/`feature/web-p0` 和 Issue #1。测试文件包含嵌套源码与 `docs/中文说明.md`，不读取已有登录配置、不接触已有实例或用户仓库。

| 真实验收 | 结果 |
| --- | --- |
| 健康、令牌换取会话、仓库列表、响应无令牌 | 通过 |
| 仓库详情、非空事件历史与 detail 脱敏 | 通过 |
| 浏览器登录、仓库/代码导航、Issue 列表/详情 | 通过 |
| 子目录、源码、带斜杠分支切换、中文文件 | 通过 |
| 浏览器下载 tar，三个文件与 BFF ReadCode 字节逐一相同 | 通过 |
| 浏览器评论、刷新后保留、API 回读唯一结果 | 通过 |
| 同键评论幂等、缺少 CSRF 与跨源写入返回 403 | 通过 |
| 浏览器退出、私有接口 401、私有页面转登录、重新登录 | 通过 |
| 浏览器 fetch 收到真实评论的 `opengit.event`、无 detail、登出后流结束 | 通过 |

九项通过，零跳过、零失败、零 flaky。最后一次完整入口运行于 08:25:56–08:26:20 UTC，Playwright 用时约 3.9 秒。本地脱敏证据位于 `web/playwright-report/integration-local-2026-12-19T08-25-56-168Z/`，该目录不提交 Git。回读 `summary.json` 的 `expected=9`、`skipped=0`、`unexpected=0`、`tokenRevoked=true` 和 `cleanup=true`，并核对临时进程、目录与原始令牌产物无残留。

验收定位并修复三项真实问题。构建期预渲染将 fixture 固化，现将首页和登录页设为动态路由。登录按钮未提交表单，现显式设置 `type="submit"` 并在交换成功后清空令牌输入。中文路径未解码便传入 gRPC，现对路径段单次解码并拒绝非法分隔符、空段与点路径。九项真实用例均覆盖修复后的路径。

另行执行 Web typecheck、ESLint 和 fixture 全回归。fixture 为 69 项通过、27 项 live opt-in 跳过，后者是九项真实套件在三个视口的常规跳过，真实验收已由上述独立入口全部执行。

首次九项结论只适用于本地单用户、SQLite、单 Web 副本、基本 SSE 与上述 P0 路径。当时 reader/outsider 权限矩阵、通知持久化与轮询、Issue 创建/状态变更、SSE 断线恢复/撤权/压力、PostgreSQL Web 集成、生产 Ingress 和真实集群安装/升级回滚均未验收。本轮未重建容器镜像，未发布或部署。准备方法与已有隔离实例配置见 [Web README](../web/README.md)。

### Web 权限、通知与 SSE 恢复

2026-12-19 在同一 macOS ARM64 环境继续执行真实扩展验收。`npm run test:integration:local` 先通过 Rust release 与 Web 生产构建，再准备四个一次性身份、两个私有仓库、双分支与中文源码、Issue #1，以及 writer 评论产生的 55 条 reader 关注通知。alice 为实例管理员和仓库 owner，reader 对两个仓库有 read，writer 只对主仓有 write，outsider 初始无权。四个验收 token 均为一小时有效的完整个人令牌，账号实际权限仍由 OpenGit 检查。

故障注入入口仅监听回环地址并使用随机秘密路径，限制身份和仓库为本次 fixture。授权和评论均通过真实 `og` 执行，游标删除和过期仅修改专用 Web SQLite，重启只作用本次启动的进程。没有在产品 API 增加测试控制入口，没有读取已有登录或修改用户实例。

| 套件 | 项数 | 本轮已验收范围 |
| --- | --- | --- |
| 基本真实 P0 | 9 | 登录退出、代码与归档字节、浏览器评论、幂等与 CSRF、基本 SSE |
| 权限矩阵 | 7 | 匿名 401、无权私有资源 404、已知资源操作不足 403、reader 协作边界、writer 状态变更、仓库 admin 与实例 admin 分离、既有会话撤权和第二仓隔离 |
| 通知 | 5 | 超过 50 条分页、安全摘要、真实 30 秒轮询、可见性刷新、单条已读与刷新持久化、来源跳转、撤权移除、读完前 50 条后完整未读摘要 |
| SSE 恢复 | 13 | 确认游标重放、Web/OpenGit 重启、超过 200 条分页、跨会话/账号/仓库及伪造游标拒绝、丢失/过期游标重新快照、撤权终止、单布局订阅与 Issue 自动刷新、自动重连和 409 恢复、容量降级轮询与恢复、限额与 abort 释放 |

完整入口于 09:18:38–09:21:13 UTC 完成，34 项全部通过，零 skipped、unexpected、flaky，Playwright 用时 122.6 秒。脱敏报告保存在 `web/playwright-report/integration-local-2026-12-19T09-18-38-483Z/`，其中 `summary.json` 记载四个 suite 的 9/5/7/13 项、`tokensRevoked=4`、`tokenRevoked=true` 和 `cleanup=true`。这轮包含默认构建。最终代码重新通过 Web 生产构建后，再以 `npm run test:integration:local -- --skip-build` 于 09:22:50–09:25:04 UTC 复验，34 项再次全部通过，Playwright 用时 122.3 秒。最终报告为 `web/playwright-report/integration-local-2026-12-19T09-22-50-067Z/summary.json`，同样零 skipped、unexpected、flaky，四令牌撤销且清理完成。

本轮发现并修复了以下问题。

- 归档原先可先响应 HTTP 200，再因异步权限错误断流。现在先核对仓库可见性并等待首块或明确 gRPC 错误，再返回下载。无权仓库和缺失分支真实返回 404，重复 ref 返回 400。首块等待也会响应浏览器取消，超时映射 504，后续传输使用背压。
- 通知 ID 的 `00` 写法原先可能被解析为上游的全部已读。现在只接受大于零的字符串 ID，真实测试确认 0、00、000、数字、缺失和未知字段均被拒绝且未读不改变。
- 共享通知计数原先只统计全部通知的前 50 条，可能漏掉后续页。首屏与轮询现在读取完整未读分页并校验 int64 游标严格递增。收件箱继续按原页起点和过滤条件刷新。
- 仓库页面现在由布局中的唯一 provider 消费真实 SSE，记录客户端已处理 ID，保存最近 200 条去重事件，断流退避重试，409 清空旧缓存并重新快照，429 降级为 30 秒历史轮询，权限撤销后清空仓库内容并停止订阅。异常响应取消底层流，页面重新可见仍遵守 Retry-After。
- 临时 HTTPS 反代现在传播上游断流，避免 Web 重启后浏览器旧流悬挂。权限测试按每次 CSRF 初始化后的 Cookie 获取新证明，继续严格检查真实权限错误。

最终源码另通过 typecheck、ESLint 和 Web 生产构建。普通 fixture 与客户端协议回归为 78 项通过，102 项 live opt-in 跳过，零失败，用时 19.0 秒。78 项包含 SSE 中文逐字节分块、CRLF/心跳、int64 精度、字段投影与通知游标边界在三个视口的九项协议测试。102 项为四套真实用例在三个视口的常规跳过，真实验收由上述独立入口执行，不能据此将真实测试记为跳过通过。

结论仍限于本地 TLS、SQLite、单 Web 副本和本表场景。reader 允许创建普通 Issue、评论及关闭自己的 Issue，不能修改他人的 Issue 或受限元数据。Issue 创建与状态变更本轮通过真实 API 验证，没有完成浏览器建单 UI。当时完整 triage/maintain、组织继承、实际 epoch 旋转、真实事件 ID 超过 2^53、慢读队列故障、上游八条共享流全部占满、会话自然到期、长时压力、PostgreSQL Web、生产 Ingress 和集群安装/升级回滚仍未验收。本轮验收未重建镜像，未发布或部署。Context7 本轮返回月度配额耗尽，新增代码依项目既有用法、本地类型和实测核对，未刷新外部库文档。


### Web P0.5 真实 epoch 轮换

2026-12-19 在同一本地 TLS、SQLite、单 Web 副本和四身份双仓库环境中，向隔离控制端新增实际 OpenGit epoch 轮换。控制端停止自有 OpenGit 进程，只修改本次临时 `meta.db` 的 `settings.epoch` 并检查恰好更新一行，然后重启。验收检查现有流结束，旧 epoch 历史及 SSE 续读返回 409，重新快照保留原事件 ID 且返回新 epoch，使用新快照恢复 SSE 后能够接收真实新增评论事件。控制操作不会进入产品路由或接触已有实例。

默认入口 `npm run test:integration:local` 先构建 Rust release 二进制与 Web 生产应用，于 14:06:42–14:09:26 UTC 完成四套 35 项验收，全部通过，零 skipped、unexpected、flaky，Playwright 用时 129.6 秒。报告 `web/playwright-report/integration-local-2026-12-19T14-06-42-874Z/summary.json` 回读为基础 9、通知 5、权限 7、SSE 恢复 14 项，`tokensRevoked=4`、`tokenRevoked=true`、`cleanup=true`。

此前一次 `--skip-build` 尝试因 `.next` 生产构建缺失而在执行测试前失败，未被计作通过，四个临时令牌仍全部撤销且临时资源清理完成。该失败报告为 `web/playwright-report/integration-local-2026-12-19T14-05-57-489Z/summary.json`。

随后增强测试，直接以旧 epoch 重新建立 SSE，真实复验发现历史接口已返回 409，但 SSE 会先返回 200 再发送控制帧关闭。报告 `web/playwright-report/integration-local-2026-12-19T14-09-36-572Z/summary.json` 为 34 项通过、1 项失败，该次未记作通过，四令牌撤销与清理均完成。修复在 SSE 开流前执行单条有界 `ListEvents` 核对代次，上游 `OUT_OF_RANGE` 或不同 epoch 直接返回 409 并清除过时游标，开流后发生代次变化仍保留控制帧处理。

修复后重新执行 typecheck、ESLint 与 Web 生产构建，均通过。最终以 `npm run test:integration:local -- --skip-build` 于 14:14:31–14:16:55 UTC 完成四套 35 项复验，全部通过，零 skipped、unexpected、flaky，Playwright 用时 129.9 秒。最终报告为 `web/playwright-report/integration-local-2026-12-19T14-14-31-230Z/summary.json`，四套仍为 9/5/7/14 项，四个临时令牌撤销且清理完成。

该轮尚未验收慢读客户端填满 64 项/256 KiB 队列、OpenGit 八条共享流全部占满、会话自然到期、30 至 60 分钟 soak 或真实超过 2^53 的事件 ID。后续新增的高风险场景证据见下节。

### Web P0.5 上游容量、会话到期与真实 int64 事件

在相同的本地 TLS、SQLite、单 Web 副本环境中，再增加三项真实 SSE 验收，完整入口最低要求由 35 项提高到 38 项。

- 上游容量由 `integration-streams.mjs` 向隔离 OpenGit 发起八条真实 Subscribe。管理员 Stats 回读 `activeStreams=8`，第九条 gRPC 请求以 `RESOURCE_EXHAUSTED` 拒绝。此时 Web Issue 和通知读取仍返回 200，SSE 发出不带事件 ID 的 `live_unavailable` 后关闭。释放八条流后统计归零，使用原确认游标恢复订阅并接收真实新增事件，客户端取消后统计再次归零。
- 会话到期仅将一次性 Web SQLite 的 reader 会话绝对 deadline 缩短为未来十秒。开流读取该未来值，随后等待真实时间越界，由产品 heartbeat 发出 `session_expired` 并关闭。旧会话及 SSE 再请求均为 401，上游流统计归零。重新交换临时 token 后可恢复真实事件。此项覆盖绝对到期逻辑，没有完成默认 12 小时全周期等待。
- 大事件 ID 通过停止 runner 自有 OpenGit，将临时 `meta.db` 的 `sqlite_sequence.events` 调到 `9223372036854775700` 后重启，再调用真实评论 RPC 生成 `9223372036854775701` 与 `9223372036854775702`。历史 JSON、SSE `id`、公开 envelope 和已确认重放均逐字保留十进制字符串。确认第一条后重连只重放第二条，历史分页无重复或精度丢失，没有伪造上游响应。

首轮以 `npm run test:integration:local -- --skip-build` 于 14:18:35–14:21:18 UTC 完成 38 项，全部通过，零 skipped、unexpected、flaky，Playwright 用时 149.3 秒。报告 `web/playwright-report/integration-local-2026-12-19T14-18-35-337Z/summary.json` 回读为基础 9、通知 5、权限 7、SSE 17 项，四个临时 token 全部撤销，`cleanup=true`。脚本语法、typecheck、ESLint 与 diff 空白检查通过。

相同源码再次以 `--skip-build` 于 14:24:02–14:26:47 UTC 复验，38 项再次全部通过，零 skipped、unexpected、flaky，Playwright 用时 151.3 秒。最终报告为 `web/playwright-report/integration-local-2026-12-19T14-24-02-254Z/summary.json`，四令牌撤销、清理均完成。最终报告检查未发现原始个人 token 或 PEM 私钥块，自有测试进程已退出。

该轮剩余缺口为真实慢读填满 64 项/256 KiB 队列、30 至 60 分钟 soak、默认 12 小时会话全周期、生产 Ingress、真实集群、PostgreSQL Web、多 Web 副本及升级回滚。队列单元测试和 BFF 两条 admission 限制均不能替代真实慢读边界。所有数据库和进程控制仅操作本轮隔离资源，该轮未提交、推送、发布或部署。后续探针与隔离集群结果见下节。

### Web P0.5 探针与发布检查

`/api/live` 仅检查 Web 进程，供 Kubernetes startup/liveness 使用。`/api/ready` 验证上游配置、32 字节会话密钥、SQLite `quick_check(1)` 和可回滚写事务，再检查真实 OpenGit health 与可选的精确兼容版本。失败只返回固定脱敏 503。就绪检查的 SQLite 锁等待为 250 毫秒，完成后恢复业务连接的 5000 毫秒等待。

独立审查发现冷初始化失败后连接被过早缓存，可能在锁释放后一直缺少会话表。修复为完整初始化成功后才缓存连接，失败关闭临时连接，下一次检查重新初始化。`npm run test:probes` 覆盖缺少上游、无效密钥、缺少密钥、目录代替数据库、损坏数据库、不可读 CA、上游离线、热写锁及冷初始化锁释放恢复九类故障，全部通过。

使用包含此修复的生产构建，于 14:30:59–14:33:46 UTC 再次完成完整真实验收。报告 `web/playwright-report/integration-local-2026-12-19T14-30-59-193Z/summary.json` 为 38 项通过，零 skipped、unexpected、flaky，Playwright 用时 151.5 秒，四个临时令牌撤销且 `cleanup=true`。独立 `probes` 回读确认正常 live/ready、错误兼容版本下 ready503/live200，以及恢复正确配置后 ready200。

本地 typecheck、ESLint、生产构建通过，普通 fixture 与协议回归为 84 项通过、114 项 live opt-in 跳过，零失败，用时 21.6 秒。一次 320px 布局断言在页面稳定前短暂溢出，重复原测试 12 次通过后，将断言改为有界等待布局稳定，完整回归通过，未修改 CSS。

Helm Chart 拒绝非单副本，提供默认关闭的 Ingress 与关闭 NGINX SSE 缓冲的注解。`deploy/verify-opengit-web.sh` 默认仅渲染，live/install 要求显式 context 与 values，install 的 Helm 与 kubectl 使用同一 context，端口转发仅清理自身进程。替身回归、shellcheck、Helm lint/render、actionlint 和差异空白检查通过。Web CI 增加九类探针回归与 Helm 工具回归，标签发布依赖 Web 任务。源码尚未推送，远端 CI 未运行。

Context7 返回月度配额耗尽，本轮新增实现依据现有项目用法、本地类型、生产构建与真实验收核对，未刷新外部库文档。

### Web P0.5 隔离 Kubernetes 真实验收

2026-12-19 14:47:52–14:49:40 UTC，在本轮新建的 kind Kubernetes v1.28.13 集群执行九项真实验收，全部通过。节点为 Linux ARM64，Web 与后端为本地 AMD64 镜像模拟运行。两者使用 TLS、独立 SQLite PVC 和单副本，不能据此推导生产性能或高可用。

当前 `web/Dockerfile` 重建的镜像 ID 为 `sha256:28c7b8d578f16b2d7707dc027a83e623fb358808a4df184bb5d3cae263774402`。后端使用本地已有的 `1.7.0-dev-0c1c651e41ba`，核对该提交到当前 HEAD 的 `src`、`crates`、`proto`、`Cargo.toml` 和 `Cargo.lock` 无差异。镜像只加载到本轮 kind，没有推送镜像仓库。

| 真实检查 | 结果 |
| --- | --- |
| Helm 安装、显式 context 的 live verifier、单副本与 PVC Bound | 通过 |
| 容器实际 UID/GID 1001、根目录写入 EROFS、会话 PVC 写入读回 | 通过 |
| 浏览器通过 HTTPS 登录真实集群 Web，建立 Secure HttpOnly 会话 | 通过 |
| 删除并重建 Web Pod，同一 PVC、原会话与事件游标继续可用 | 通过 |
| 重建后真实评论触发 SSE，浏览器 abort 后上游活跃流归零 | 通过 |
| 后端缩为零，ready503/live200、Pod Ready=False、就绪端点归零、Web 重启数保持零 | 通过 |
| 后端与原 PVC 恢复，ready200、原会话200、Web Pod 和重启数不变 | 通过 |
| Helm 升级为错误兼容版本配置，ready503/live200、会话仍可读 | 通过 |
| Helm rollback 到原配置，ready200、Cookie/PVC/游标均保留 | 通过 |

最终脱敏报告为 `web/playwright-report/cluster-local-2026-12-19T14-47-52Z/summary.json`，回读 `success=true`、九项 passed、`webTokenRevoked=true`、`cleanup=true`。前三次测试驱动失败单独保留，两个涉及随机端口下 CLI 主机绑定，一个涉及 Protobuf JSON 省略零值，修正驱动后完整重跑，未将失败计作通过。

清理回读确认临时 token 已撤销、自有 kind 集群及节点容器不存在、自有镜像 tag 和私有凭据已删除、全局 kubeconfig 摘要不变，既有集群和容器未改动。浏览器使用回环 HTTPS 代理及 port-forward，gRPC 继续验证临时 CA 与主机名。没有验证生产 Ingress、外部负载均衡、第三方存储、PostgreSQL Web、多副本或跨应用镜像/数据库格式升级回滚。此次 Helm 回滚仅覆盖同一应用镜像下的兼容配置故障。本轮未提交、推送、发布，也未部署到既有环境。

### Web P0.5 真实慢读队列溢出与恢复

新增 `npm run test:integration:p05`，默认构建后先在第三个一次性私有仓库运行传输故障，再运行既有 38 项真实套件。Node HTTP 客户端通过生产认证路由建立真实会话，向回环 BFF 发送 Cookie 和已确认 `Last-Event-ID`，收到响应头即暂停 TCP 响应读取。测试通过真实 gRPC Comment 写入事件，不修改产品 64 项/256 KiB 队列，不插入伪造事件或上游响应。负载阶段仅对自有实例关闭请求限速，以独立覆盖背压故障，完成后重启恢复默认限速再执行四套验收。

首个驱动尝试错误地将 after 放入 SSE query，得到预期的 400。该次失败记录在 `integration-local-2026-12-19T14-54-04-868Z/summary.json`，四令牌撤销且清理完成。修正为协议要求的 `Last-Event-ID` 后，14:55:38–14:58:38 UTC 的报告显示生成 6500 条真实评论后，上游活跃流从 1 降到 0，此时客户端仍暂停读取。恢复读取后得到唯一、不带 ID 的 `resync_required` 并结束，重新订阅 200、取消后活跃流归零，随后 38 项真实测试全通过。

增强为完整重新快照后，于 14:59:17–15:02:19 UTC 复验。最终报告 `web/playwright-report/integration-local-2026-12-19T14-59-17-679Z/summary.json` 回读 `slowConsumer.passed=true`，生成 6500 条评论后触发溢出和释放，33 页历史严格递增、共 6502 条真实事件，与初始 2 条加已确认写入数完全一致。使用新快照末尾游标重新订阅返回 200，收到真实新增评论事件，取消后活跃流再次归零。故障及恢复用时 15.7 秒，随后默认限速下的 38 项真实测试全部通过，零 skipped、unexpected、flaky，四个临时令牌撤销且 `cleanup=true`。

此检查覆盖真实小事件填满队列的项数边界，未用超大公开事件单独触发 256 KiB 字节边界。独立字节上限、项数上限、出队后恢复容量及非法长度由协议回归验证。约 6500 条是本机 TCP 缓冲下观察到的写入数量，不是产品队列大小，也不是吞吐或生产容量结论。慢读通过回环 HTTP 直连 BFF 的受控客户端执行，生产 Cookie 属性未更改，不能替代生产 TLS/Ingress 故障验收。

最终源码再次通过 typecheck、ESLint、生产构建和九类探针回归。新增项数/字节双上限协议用例后，三视口普通回归为 87 项通过、114 项 live opt-in 按预期跳过，零失败，用时 21.7 秒。shellcheck、Helm lint/render、验收工具默认不访问集群、显式 context、Ingress 强制注解，以及正常/失败路径的转发清理均通过，actionlint 和差异空白检查通过。

剩余发布验证包括 30 至 60 分钟 soak、默认 12 小时会话全周期、生产 Ingress、外部存储、PostgreSQL Web、多 Web 副本和跨应用版本升级回滚。多副本当前由 Chart 明确拒绝。

最终审查对游标存储复现同类冷初始化问题。临时数据库被真实写事务锁定时，首个游标签发失败，锁释放后仍报 `no such table: web_event_cursors`。修复 `cursorDatabase()` 为建表和初次清理完整成功后才缓存连接，失败关闭临时连接。新增 `cursor-store.spec.ts` 在三个视口项目中使用独立临时 SQLite 和真实锁，先断言初始化失败，再验证锁释放后签发与确认均恢复，不使用已有数据库。

包含游标修复的最终源码通过 typecheck、ESLint、生产构建、九类探针，以及三视口 90 项普通回归，114 项 live opt-in 跳过、零失败，用时 20.7 秒。随后 `npm run test:integration:p05 -- --skip-build` 于 15:08:57–15:11:58 UTC 完成真实慢读及四套 38 项复验，全部通过，零 skipped、unexpected、flaky。报告 `web/playwright-report/integration-local-2026-12-19T15-08-57-702Z/summary.json` 的慢读结果为 7000 条真实评论、36 页共 7002 条完整事件、控制帧与释放成功、重新快照后新事件接收成功，故障恢复用时 16.3 秒。四个令牌均撤销，临时数据清理完成。6500 与 7000 的差异来自本机 TCP 缓冲及调度，不改变产品 64 项队列阈值。

为使集群证据覆盖游标修复，再次重建当前 Dockerfile，最终镜像 ID 为 `sha256:ee8ff4bfe3b651be08d021d7f97db0356e99c3fdb8b24340256c98e966d0025d`。新建第二个独立 kind 集群，于 15:12:50–15:14:39 UTC 重跑上述九项检查，全部通过。最终报告为 `web/playwright-report/cluster-final-2026-12-19T15-12-50-443Z/summary.json`，`success=true`、`cursorColdInitializationFixIncluded=true`、`webTokenRevoked=true`、`cleanup=true`。本次没有测试驱动失败。清理再次确认自有集群、节点、镜像 tag 和凭据已删除，全局 kubeconfig 摘要不变，五个既有容器继续运行。适用范围仍限 ARM64 kind 节点上的 AMD64 模拟工作负载、单副本 SQLite、回环 HTTPS 和同镜像配置回滚。

### 单实例负载测试

本机 Docker 虚拟环境中的 Linux ARM64 release，容器限制 2 核、2 GiB、禁用外部网络，客户端和服务共用配额。元数据测试通过回环 gRPC 使用 SQLite，关闭限流与定时维护。测试含 20 个账号、100 个仓库、10,000 张预置工单，10 个客户端持续 600 秒，读写比为 9 比 1。结果不能代表跨机网络、物理 SSD、默认限流、生产流量或断电恢复。

初次 1.7 集成测试中有一次写入超过 5 秒，重启核对 15,793 笔已确认写入和全部预置工单一致。该次超时是否已提交无法追溯。后续为测试增加未确认写入追查，在临时源码副本注入一次未发出的写入与一次提交后缺失的回执，准确检出两笔失败，其中一笔已提交，另一笔未找到。移除故障后短测通过。

采用 SQLite 写入排队并保留空闲连接后，按相同规模和原有 5 秒超时复测。服务启动到就绪用时 86.12 毫秒，空闲 300 秒后的 RSS 为 3,960 KiB。600.32 秒内读取 153,108 次、写入 17,012 次，零错误。读、写、全部请求的 P95 分别为 5.87、20.95、9.19 毫秒。重启后逐项核对 27,012 张工单，全部一致。该完整负载构建已包含服务修复，之后补入的未确认写入诊断分支另以短测和故障注入验证。

在另一同配额的 Linux ARM64 容器中，用 Git 2.43.0 推送 1 GiB 随机文件，在一条归档慢读期间克隆并核对 HEAD。服务进程树采样峰值为 324,732 KiB（约 317 MiB）。取消归档后 56.16 毫秒观测到活跃传输数归零。该内存值不含独立客户端。


## 1.6.1

macOS ARM64 上 78 个进程集成测试、11 个单元测试和 61 个 PostgreSQL 与跨引擎场景通过。先在旧实现复现前 64 项待审批和单项无法快进造成的队列阻塞，再验证两个数据库的跨仓进度。另测超大评审续读、正文空字符、跨段回复、撤权、CI 轮换确认前拒绝、撤销失败回滚和新令牌重新上报。

格式、严格 Clippy、Rust 文档、release 构建、actionlint、Compose 配置和 Helm 严格检查通过。修复离线指南中的协议链接后，解压校验 37 个文件和 91 个相对链接。描述符重编译一致，159 个 RPC，核对 1.3.0 至 1.6.0 的既有声明。两种数据库从 1.5.0 经 1.6.0 升级，三个版本客户端可读旧评论。在线备份、单仓预演与替换、另一仓写入保留、编号、GC 和停服校验通过。[主分支验证](https://github.com/zhubby/OpenGit/actions/runs/50118011879)和[标签发布](https://github.com/zhubby/OpenGit/actions/runs/50118011646)均通过。回读[正式版本](https://github.com/zhubby/OpenGit/releases/tag/v1.6.1)的 7 项附件，核对 6 项摘要与双架构包内清单。GHCR 的 `1.6.1` 和发布时的 `latest` 都指向 `sha256:04201c8078965e3196ee33bbc0aa5ebd1b01bc806bfc2e555216f5ce06e10c99`，覆盖 Linux AMD64 和 ARM64。

## 1.6.0

macOS ARM64 通过 75 项集成测试、11 项单元测试与 58 个 PostgreSQL 场景。覆盖在线备份及并发发布、两种数据库双向还原、单仓权限和审批、LFS 与附件、关联保护、模拟切换中断、慢速归档、定时回收和故障隔离。先复现评审编号冲突和幂等请求重复建单，修复后单仓恢复 5 项回归均通过。

格式、严格 Clippy、Rust 文档、release 构建、actionlint、Compose 配置和 Helm 严格检查通过。本机离线包校验 37 个文件和 88 个相对链接，独立协议描述符重编译一致，列出 157 个 RPC。解压后实测激活、导入、重启、查询与停服校验。在两种数据库上从 1.4.0 经 1.5.0 升到 1.6.0，三个版本的客户端都能读到旧评论。用在线快照预演和替换单仓，核对另一仓库的新工单、目标仓库的旧分支与编号，并执行 GC 和停服校验。首次 Linux 镜像检查在 Compose 备份卷 JSON 断言失败，改为实际挂载并验证缺失目录。双架构镜像和容器内备份以修复后的标签工作流为准。没有部署到实际 Kubernetes 集群。

## 1.5.0

本机 macOS ARM64 通过 65 项集成测试、10 项单元测试和 46 个 PostgreSQL 场景。覆盖跨仓快照更新、审批失效、撤权、目标分支前进、行内回复分页和变基后双方提交图。格式、严格 Clippy、Rust 文档、release 构建、Compose 配置和 Helm lint 通过。

本机离线包校验 34 个文件和 70 个相对链接，独立协议重编译结果与包内描述符一致，列出 154 个 RPC。解压后用真实进程验证重启和协作查询。Linux 双架构交付另由标签工作流验证。

## 1.4.0

本机 macOS ARM64 通过 63 项进程集成测试、10 项单元测试和 44 个 PostgreSQL 场景。双管理员轮换在修复前错误成功，修复后返回 PermissionDenied，旧密钥仍可克隆。另验证新密钥替换、策略叠加、双向镜像预演、批量导出部分失败、Webhook 过滤与重投。

格式、严格 Clippy、Rust 文档与 release 构建通过。解压本机离线包后校验 33 个文件和 64 个相对链接，独立协议重编译与包内描述符相同，列出 152 个 RPC。实测激活、导入、重启、查询与停服校验。Compose 配置检查和 Helm lint 通过。Linux 容器启动和双架构交付以标签工作流为准。

## 1.3.0

本轮以 `v1.2.0` 为基线，在 macOS ARM64、Rust 1.100.1 和 PostgreSQL 17.11 上验证。

- `cargo test --locked --offline` 通过 61 个集成测试和 10 个单元测试。格式、全部 Rust 包的严格 Clippy、Rust 文档构建与本机 release 构建通过。
- [PostgreSQL 回归脚本](../packaging/check-postgres.sh)通过 40 个场景，包含 PostgreSQL 同引擎恢复及与 SQLite 双向恢复。[看板场景](../tests/scenarios/projects.rs)在恢复后核对迭代、卡片顺序、备注和保存查询，重新执行查询并读取真实文件命中。
- [SQLite 升级测试](../tests/scenarios/hosting.rs)保留已有账号和仓库，分别从格式 5 和 7 开始，在第 7 和第 11 步制造表名冲突，确认建表和版本记录一并回滚。另在隔离的 PostgreSQL 实例上使用 `v1.2.0` 原始 SQL 建库。分别在第 7 和第 11 步制造冲突，均回滚至格式 5。排除冲突后连续两次执行迁移，确认格式 12、原用户和实例代次，离线校验通过。
- [客户端场景](../tests/scenarios/client.rs)使用真实 Git 验证首次导入失败、复用原仓库重试、批量导入、元数据冲突和其他推送抢先写入标签。另从 `v1.2.0` 标签源码离线构建旧服务端，确认新版 `og` 的首次导入、`--resume` 和批量重试均在拉取上游前提示升级。
- [历史导入和恢复场景](../tests/scenarios/history.rs)验证来源不符、同名作者、原编号与本地编号冲突、缺少父项、受限令牌、撤权、归档、重复导入和失败续传。导入的历史 MR 不能合并。SQLite、PostgreSQL 同库及双向恢复后复核讨论答案、Wiki 修订及导入来源映射。仓库元数据导出不包含个人数据。
- [讨论区](../tests/scenarios/forum.rs)、[Wiki](../tests/scenarios/wiki.rs)通过真实进程验证检索、版本冲突、权限撤销、归档和只写令牌的响应边界。Wiki 多页快照导出核对正文、版本和清单。
- macOS ARM64 离线包解压后通过 31 项 SHA-256 校验和 53 个本地文档链接检查。独立协议重新编译出的描述符与包内文件逐字节一致。`grpcurl` 列出 150 个 RPC，较基线新增 48 个。
- 使用包内服务与 `og` 激活临时实例、建立两个仓库、执行文档中的 GitHub 和 JSONL 示例、采纳讨论答案、导出 Wiki 和协作元数据、通过 `og api` 读取 Wiki。重启后复核跨仓卡片、迭代、个人查询、已采纳答案和导入去重，停机校验通过。
- actionlint、ShellCheck、Helm lint 和两种数据库模式下的 Helm 渲染、Compose 配置解析通过。双架构镜像和 Linux 上的容器验收由标签工作流执行。本地未做 Linux 压力测试或生产部署。

## 1.2.0

- 项目通过 20 项集成和 5 项单元测试。格式、严格 Clippy、actionlint、shellcheck 和 Helm lint 通过。独立验证未注册的 gRPC 服务返回 Unimplemented，适配器拒绝其他协议。
- 两个架构离线包各通过 19 项文件校验。从解压目录执行 Compose 激活、重建、停服校验和 Helm 渲染。AMD64 镜像通过 ARM64 主机仿真运行。
- 空库直接创建 OpenGit 表。异构数据库拒绝启动。现有格式重启和同格式备份还原均通过。
- macOS ARM64 上运行 Docker Compose v5.5.0。通过 TLS 激活和建仓。移除激活挂载，重建后可访问原仓库。
- 在独立的 kind Kubernetes v1.28.13 集群用 Helm v4.3.1 安装。通过激活、滚动更新、移除 Secret 和复用保留的 PVC。SSH 主机密钥摘要一致。
- 两种部署分别使用适配器克隆，用 HTTPS、SSH 查询 HEAD，提交号与克隆结果一致。集群使用本地存储和端口转发。未验证外部负载均衡器或第三方存储驱动。

## 1.1.0

### 发布前回归

- 使用 1.1.0 锁文件在 macOS ARM64 上交叉编译 Linux ARM64 和 AMD64。两个离线包各通过 11 项校验。使用本地 Ubuntu 24.04 基础层构建并通过镜像冒烟测试。AMD64 在本机仿真。actionlint、shellcheck 和 git diff --check 通过。
- 审查基线通过 15 项集成和 5 项单元测试。修复后 `cargo test --locked` 通过 18 项集成和 5 项单元测试。格式和严格 Clippy 检查通过。
- [故障测试](../tests/scenarios/failures.rs) 验证旧读事务期间的备份和数据库格式保护。[文件测试](../tests/scenarios/embedded.rs) 核对文件模式及分支拒写前后的对象数量。[客户端测试](../tests/scenarios/og.rs) 验证 Git 子进程的凭证边界。
- 下文保留开发阶段的测试环境和各次样本。正式产物以[发行页](https://github.com/zhubby/OpenGit/releases/tag/v1.1.0)及其 SHA256SUMS 为准。

### og 客户端验收

- [命令行旅程](../tests/scenarios/og.rs) 通过真实子进程激活、登录、建仓、克隆、推送和创建 MR。临时目录隔离两个账号。授权后批准 MR，撤权后票数归零。合并同步关闭 Issue。
- 验证令牌不进入登录输出、主机绑定、登录文件权限与失败保留。上传跨多个分块的附件，下载后逐字节核对，拒绝覆盖同名文件。
- 临时 CA 验证未知证书拒绝连接。指定 CA 后激活、克隆、登记并撤销 SSH 公钥、创建 Issue 和退出均通过。
- 加入 og 后项目通过 15 项集成测试和 5 项单元测试。fmt、Clippy、actionlint、shellcheck 和 git diff --check 通过。两个 Linux 架构的离线包各通过 11 项文件校验。镜像内执行 og health 查询通过。

### 嵌入式 Git

- 开发版使用 git2 0.21.0 和捆绑的 libgit2 1.9.8。macOS ARM64 使用 Git 2.56.1 作为客户端。服务进程的 PATH 为空。
- `cargo test --locked` 通过 13 项集成测试和 3 项单元测试。fmt、Clippy 严格检查、actionlint、shellcheck 和 git diff --check 通过。
- [三协议互通](../tests/scenarios/native.rs) 覆盖 HTTP 克隆、SSH 推送、适配器读取、保护分支拒绝、公钥撤销和非回环明文拒绝。
- [嵌入式仓库测试](../tests/scenarios/embedded.rs) 覆盖锁冲突后重试、增量推送、附注标签、多引用、强推策略、浅克隆与补全历史。验证八种代码读取和 tar 内容。连续两次 GC 后用独立 Git 执行 fsck 并重新克隆。损坏 Pack 或索引尾部时 verify 失败。
- [协议测试](../crates/git-protocol/src/lib.rs) 验证截断、错误校验和与配额不足均不提交引用。隐藏引用不进入公告。按隐藏对象 ID 发起的直接拉取被拒绝。
- Linux ARM64 使用 Git 2.43.0 作为客户端。发行模式另跑 11 项集成测试。该测试容器缺少 OpenSSH 工具，跳过两项公钥场景。三种客户端的容器互通另行验证。

### 大仓库传输

- 在 Linux ARM64 容器中限制为 2 核和 2 GiB 内存。运行 [big_git](../tests/scenarios/budget.rs)。128 个 8 MiB 随机文件经 gRPC 适配器推送。克隆期间保留未消费的归档流。
- 首轮服务进程树 RSS 峰值 1080468 KiB，超过 1 GiB 门槛。调整 libgit2 窗口与缓存后按相同标准复测，峰值 321456 KiB。克隆提交一致。单次测试耗时 467.91 秒，包含造数和客户端操作。
- 大文件测试后调整了引用加锁和写意图的顺序。调整后复跑了常规测试和两种架构的镜像验证。未重跑十分钟协作负载。

## 2026-12-20 Web 真实协作工作流本地验收

本批实现个人与组织建仓、版本绑定基础设置、Issue 新建编辑及状态和多人指派、真实 MR/Review 与保护合并、组织团队继承与仓库权限，以及 Release 列表、详情、创建编辑发布和附件上传下载。具体范围及边界见[交付计划](plans/2026-12-20-004-feat-web-collaboration-workflows-plan.md)。用户排除的第 4、5 项未实施。

macOS ARM64 本地十二套真实 TLS 验收最终 94 项全部通过，零跳过、零 unexpected、零 flaky。报告为 `web/playwright-report/integration-local-2026-12-20T04-56-35-865Z/summary.json`，回读 `cleanup=true`、四枚测试令牌撤销和临时实例移除。新增覆盖 201 条仓库、Issue 与评论、大于 4 MiB 讨论历史、原生 Git 推送克隆、triage/maintain、继承撤权和真实浏览器确认合并。

验收中修复空仓设置发送未变更默认分支导致保存失败、评论刷新状态、首屏 SSR 与 SSE 初始追赶之间漏刷新，以及旧入口定位和分页测试对通知总量的过时假设。SSE 回归确定性暂停首次历史响应，在 SSR 后写入评论，再分别验证历史追赶和实时流更新，草稿均保留。

Rust release 全部包 117 项通过，标准负载测试 1 项 opt-in 保持 ignored，此项不属于 94 项真实 TLS 套件。新增评论分页真实进程测试在 SQLite 和独立 PostgreSQL 17.11 各通过一次，PostgreSQL CI 已接入同一用例。Rust 格式、严格 Clippy、Web 类型、Lint、786 条双语词典和生产构建通过。fixture 回归 321 项通过、282 项真实 opt-in 按预期跳过，多引擎字体 26 项、九类探针故障及部署验收脚本安全回归通过。

本段为本地证据，CI 与常驻集群部署结果单独追加。Issue 时间线首批 200 条满页会提示可能不完整，Release 上传和下载上限均为 1 GiB，上传按 64 KiB 分块并校验长度与 SHA-256。Release 列表当前依赖无分页上游接口，首屏附件查询随发布数量增长，大规模发布首屏性能未做压力验收。实体设备、跨 Tailnet 设备和长时压力不在本次自动化结论内。

## 2026-12-20 协作工作流 CI 与默认集群验收

[650f48d 完整 CI](https://github.com/zhubby/OpenGit/actions/runs/50586059148) 的 Web、Linux AMD64/ARM64、PostgreSQL 和十二套真实 TLS 均成功。下载回读真实报告为 94 passed、0 skipped、0 unexpected、0 flaky、cleanup=true，四枚令牌撤销。AMD64 PostgreSQL 日志确认 80 项通过，包含新增评论分页场景。通知测试修复初始化竞态后，本地完整 94 项亦再次通过，报告为 `web/playwright-report/integration-local-2026-12-20T05-23-22-648Z/summary.json`。

默认集群已部署 ed07b44 固定 AMD64 镜像，后端 revision 6、Web revision 8、数据库格式 14。650f48d 仅修改测试和目录地图，产品输入相同。Tailscale 实际入口完成 13 组协作、中英双语三视口、6 组 Admin 及原 9 项 P0，最终报告均 passed 且 cleanup=true。集群脚本另修复 Issue 指派后页面快照尚未更新就继续状态写入，以及审计翻页立即读取旧页的测试时序，修正后的相应用例已在线复验。详细提交、镜像、报告路径及恢复边界见[集群记录](cluster.md#真实协作工作流部署)。

部署后 64 项原数据与资源检查全部通过，47 表 97 行原记录、格式与 epoch、应用和 SSH 身份、三个卷、五个 Service、六个运行时 Secret 及数据库 Pod 保持。九个临时普通账号禁用且令牌清零、四个临时仓库软删、一个空组织删除。临时管理员令牌撤销并实际拒绝，原管理员令牌 ID 精确保留，私有 token/Cookie 文件已删除。禁用与软删记录按产品保留期留存。

本次没有新增第 4、5 项能力，也未在常驻集群注入全局故障、进行长期压力或另一台实体 Tailnet 设备验收。本轮恢复资料仅为已核目录和摘要的在线副本，未做停写配对快照或独立恢复演练。

集群验收脚本等待修正提交 `4724578` 的[后续完整 CI](https://github.com/zhubby/OpenGit/actions/runs/50587808026) 再次全部成功，94 项真实 TLS 零跳过、零 unexpected、零 flaky，cleanup=true、四枚令牌撤销。报告已下载回读至 `web/playwright-report/ci-workflows-4724578/`。产品与镜像输入没有改变，部署配置和结果文档另行提交。

## 2026-12-20 Release Web 写入与常驻集群验收

本地 P0.5 runner 以临时 TLS 实例完成 95 项真实测试，零 skipped、unexpected、flaky，包含 Release 浏览器创建、中文附件流式上传、发布和下载。常驻集群部署后，真实 Tailscale HTTPS 入口再次通过同一路径，报告 `web/playwright-report/cluster-release-c5ae647/summary.json` 为 passed。Web revision 9 使用固定镜像摘要，后端 revision 7，格式 14，Web、后端和 PostgreSQL Pod 均 Ready 且重启为 0，`/api/ready` 返回 ready=true、OpenGit 检查通过。

集群验收使用自建临时普通账号和私有仓库。BFF 创建草稿并上传中文文件名附件 49,152 字节，服务端流式校验长度和 SHA-256，发布后下载响应逐字节相同。完成后仓库从可见列表移除，账号由管理员 CLI 禁用，令牌撤销，active streams 回读为 0。既有 PVC、Secret、数据库、账号和原仓库未修改。

该次真实入口证据仍限单 Web 副本和单一实体网络路径，未验证 1 GiB 极限传输、多副本 HA、长时压力、外部 Ingress、跨设备 Tailnet 或 PostgreSQL 故障恢复。

## 2026-12-31 1.17 Compose、升级与恢复验收

在 macOS ARM64 的 Docker/OrbStack 一次性环境中运行 `deploy/test-compose-117.sh`（现名 `deploy/test-compose-stability.sh`）。脚本为每次运行生成随机 Compose 项目名、四个临时端口和临时 TLS/激活/会话密钥目录，使用当前源码构建的 Linux `x86_64` Core 镜像和 Web 生产镜像。退出时删除项目、卷、网络和临时目录，没有连接常驻实例。

| 真实检查 | 结果 |
| --- | --- |
| 基础 Compose 与备份覆盖渲染 | 通过 |
| Core 与 Web 同时启动，两个容器健康，`/api/live` 和 `/api/ready` | 通过 |
| 激活管理员、Web `/api/auth/csrf` 和密码登录、CSRF Cookie 会话 | 通过 |
| 移除 bootstrap 覆盖后创建 `alice/demo`，重启后仓库和会话仍可读 | 通过 |
| 停写后 Core `verify`、外置备份和 `migrate` 两次幂等重跑 | 通过 |
| 维护后 Core/Web 再次 Ready，`og auth status` 和仓库详情回读 | 通过 |
| 恢复到新目录，`verify`、`local-only` 恢复门禁、管理员和仓库 SQLite 回读 | 通过 |
| 修改 `manifest.json` 摘要后拒绝恢复 | 通过 |

验收同时通过 Web `npm run lint`、`npm run typecheck`、`npm run check:i18n`、`npm run build`，以及 Rust `cargo check --workspace` 和 `cargo test --workspace --locked`。Rust workspace 进程与库测试全部通过，2 个已有负载测试保持 ignored。之前一次脚本失败是因为本地标签镜像仍是旧 Core，返回 `BeginPasswordLogin` 未实现，重建当前源码 Linux 镜像后复验通过。另一次损坏快照测试只追加了 JSON 空白，修改为真正替换 manifest 摘要后复验通过，这两次失败均不计入最终通过结果。

当次 1.17 验收中，PostgreSQL Compose 覆盖已通过 `docker compose config --quiet`，本机没有可用 PostgreSQL 容器镜像，因此没有把 PostgreSQL Web/Core Compose 启动冒充为端到端通过。生产 HTTPS 反向代理、跨主机恢复、多 Web 副本、低资源和长时压力也未在该轮执行。本地验收使用 `WEB_COOKIE_SECURE=false` 仅为回环 HTTP，生产必须设置 HTTPS `WEB_ORIGIN` 并保持 Secure Cookie。

## 2026-12-31 · 1.18.3 性能基线与压力回归

本轮所有性能报告保存在忽略目录 `target/perf-1183/`，原始 JSON 未纳入提交。基线为 1.18.2 release 二进制，候选为当前工作区 release 构建。macOS ARM64 主机有 10 个逻辑 CPU 和 32 GiB 内存，使用 Rust 1.100.1、Git 2.56.1、PostgreSQL 17.11。报告由独立临时 SQLite 或 PostgreSQL 数据库生成，服务只监听回环地址，未读取常驻配置。

- 双引擎各五轮、每轮 30 个 RPC 样本和 5 轮 Git 样本的性能门禁通过。`python3 tests/check-performance.py target/perf-1183/pairs` 重算分位数并拒绝缺失报告、重复 `run_id` 和归档 p95 人为升高的负例。低干扰 SQLite 另以 60 个样本和单轮 Git 操作各运行五轮。
- 低干扰 SQLite 五轮 p95 中位数为 `ListCommentPage` 4.24→0.98 ms、`ListNotifications` 3.22→0.73 ms、`SearchResources` 3.59→2.35 ms、目录 2.40→1.50 ms、归档 10.26→9.43 ms、上传 12.49→10.19 ms、下载 2.48→1.73 ms。Git clone 106.21→102.79 ms、push 94.88→92.39 ms、fetch 94.26→91.95 ms。候选资源结束中位数 RSS 25.7 MiB、最多 22 个文件描述符和 5 条观测连接，基线为 25.1 MiB、19 个文件描述符和 4 条观测连接。
- 配对报告中的 PostgreSQL 关键 p95 为评论 38.33→2.83 ms、通知 35.66→2.60 ms、搜索 9.94→4.30 ms。计划检查确认仓库主键、评论 `thread`、事件 `event_repo` 和通知 `inbox_pkey` 被使用。按仓库读取避免了旧的所有者加名称拼接全表扫描。
- Web 三轮性能门禁通过。仓库、Issue、事件历史 p95 中位数分别为 8.4→6.4、23.4→10.4、14.9→9.0 ms。首页 FCP 140→120 ms，SSE 实时送达 508.3→504.5 ms，重播 11.3→10.0 ms。慢读测试生成 6,500 条评论，回读 33 页、6,502 条快照事件，重连 200，取消后活动流为零。
- release Rust 工作区通过 144 个 journeys 测试、22 个 core 测试、79 个 Web 相关或协议场景以及其余 crate 测试，4 个受控负载仍保持 ignored。严格 Clippy、fmt、性能脚本 ruff 和 Web 性能门禁均通过。CI Linux AMD64/ARM64 增加元数据短压、p95 200 ms、零错误和重启完整性检查，并设置 `pipefail`。
- 十分钟完整 SQLite 元数据压力共完成 171,290 次请求，读 154,161、写 17,129，零错误，合并 p95 11.46 ms，RSS 采样峰值约 27.2 MiB，队列归零。重启后逐条核对 10,000 条初始工单和 17,129 条确认写入，零不匹配。短压 120 次请求同样零错误，重启核对 12 条写入。
- macOS 运行 128 个 8 MiB 随机文件的大仓库传输通过，源和克隆 HEAD 一致，服务进程树峰值 RSS 332,224 KiB，归档取消后 55 ms 释放名额。四仓 40 万行索引搜索通过，p95 164.6 ms，结束 RSS 35,104 KiB。PostgreSQL 备份、恢复、写屏障、共享流容量和卷标记专项 7 项通过。

这些结果来自同机回环和隔离 TLS。Git push/fetch 的 PostgreSQL 候选结果有本机抖动，不能据此宣称所有传输提速。大仓库的 Linux procfs、2 核和 2 GiB 资源门槛仍需在对应发布环境重跑。公网 Ingress、跨主机恢复、多 Web 副本和外部对象存储未在本轮验证。最后一轮 Compose 和完整 Web 122 项验收使用早于本轮数据库探活修正的构建，未重复运行常驻集群。

## 2026-12-31 1.18.2 清理、Compose 与 HTTPS 回归

本轮在当前工作区源码上重新构建 Linux AMD64 Core 离线包和 Web 生产镜像，随后运行 `packaging/check-deploy.sh`。Core 使用 `x86_64-unknown-linux-gnu` 目标和 Homebrew `x86_64-linux-gnu-gcc` linker，Web 使用 `web/Dockerfile` 的 `linux/amd64` 生产构建。两个 Compose 项目均为一次性随机项目，退出时删除容器、卷、网络和临时密钥。

| 真实检查 | 结果 |
| --- | --- |
| Helm 严格 lint、SQLite/PostgreSQL 渲染和非法配置拒绝 | 通过 |
| SQLite Core/Web 启动、初始化、账号邮箱、仓库创建、重启持久化、健康回读 | 通过 |
| PostgreSQL 17 Compose 启动、数据库 TLS、账号激活、仓库创建和重启回读 | 通过 |
| 在线备份 manifest 摘要、停写迁移、巡检和容器重建 | 通过 |
| 备份目录存在性检查，缺失 bind mount 被拒绝且不自动创建 | 通过 |
| SQLite 同版重复迁移、恢复到新目录、巡检及账号与仓库回读 | 通过 |
| SQLite 拒绝 manifest 摘要被改写的快照 | 通过 |

完整 `cargo test --workspace --locked` 中，`journeys` 通过 144 项，3 项受控负载或跨版本用例保持 ignored。Web 验收运行 `cd web && npm run test:integration:local -- --skip-build`，通过当前 Rust release 二进制和 Next 生产构建启动隔离 OpenGit、Web BFF 与 TLS 反向代理。报告为 `web/playwright-report/integration-local-2026-12-31T02-06-07-002Z/summary.json`，真实 live 套件 122 项全部通过，`skipped=0`、`unexpected=0`、`flaky=0`、`cleanup=true`。报告确认 `tls=true`、`secureCookies=true`、live/ready 探针通过、Web 不兼容版本被拒绝后可恢复，导入队列、过期会话、权限、Issue/MR、附件、SSE、Git HTTPS/SSH 和 Web 重启后的会话与游标均完成回读。

提交前修正了搜索地址、跨库快照顺序和字段类型、附件配额及 PostgreSQL 附件读取。存储修正后，SQLite 10 项定向测试、临时 PostgreSQL 17 实例及双向跨库 5 项定向测试均通过。整库恢复回读个人资料、置顶仓库和主页布局。两种引擎的单仓恢复均验证了拒绝损坏的 Issue 附件、恢复缺失的本地附件、执行 GC 后下载并核对原文，以及拒绝超配额上传。

上述 Compose 与 Web 验收使用较早的构建，最后一轮修正后未重跑这两项验收。本轮未演练从 1.17 旧实例直接升级、PostgreSQL 容器内恢复或跨仓附件 ID 冲突，也未写入常驻集群。公网 Ingress、跨主机恢复、多 Web 副本、外部对象存储或长时压力仍待验证。1.18.2 的部署证据限于本机隔离 Compose 和回环 HTTPS，生产环境仍需使用正式证书、HTTPS `WEB_ORIGIN` 和 `WEB_COOKIE_SECURE=true`。
