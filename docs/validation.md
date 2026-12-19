<!--
[INPUT]: 实例进程、Git 和 og 命令、真实 Web API/浏览器验收、协作历史、在线备份、单仓恢复、自动巡检、加密归档、并发负载、数据库迁移、跨引擎恢复、容器和构建输出。
[OUTPUT]: OpenGit 验收证据及适用边界。
[POS]: 区分交付、实测与待验证项，供发布检查使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 本地验收

## 1.7.0-dev 本地开发验证

macOS ARM64 上常规进程测试 85 项、单元测试 15 项和 PostgreSQL 17 与跨库恢复场景 67 项通过，另单独执行[负载用例](load.md)。格式、macOS 和 Linux ARM64 严格 Clippy、文档与 release 构建通过。重复挂载、事件锁超时和归档兼容性回归见[审查记录](review.md)。

- 128 MiB 冻结副本在复制期间允许创建新发布，备份中的发布元数据与 Git 标签均保持在冻结点。核对撤权阻止发布、外置副本独立 inode、重启清理和跨库恢复。
- 另外用离线包实际上传 128 MiB 随机附件。SQLite、PostgreSQL 各执行一次在线备份，耗时 1.24 和 1.25 秒。在外置暂存目录出现后创建工单，分别在 8.7 和 14.4 毫秒后成功，均早于快照发布。从两份快照分别恢复到新 SQLite 实例，核对旧工单存在、新工单不在，下载附件的 SHA-256 与源一致。该计时只代表本机单次采样。
- 离线包解压校验 42 个文件和 112 个本地链接。独立协议重编译与描述符一致，共 161 个 RPC，1.3.0 至 1.6.1 既有声明保持不变。SQLite 和 PostgreSQL 从 1.6.0 经 1.6.1 升级到开发版格式 12，三个客户端能读取原评论，单仓预演、替换、其他仓库写入保留、编号防重用与 GC 通过。合并队列退避在服务重启后保留，取消和成功合并会清理退避记录。
- Linux ARM64 本地容器验证无 Git 的非特权启动、SIGTERM、停服核验和 Compose 双库激活、备份、重建与 TLS。PostgreSQL 16 镜像使用 AMD64 模拟。通过 actionlint、Compose 配置、Helm 严格检查和模板渲染，未连接真实集群。
- promtool 校验文本，实际 OpenTelemetry Collector 连续两次接收 OTLP 指标。restic 0.20.0 本地目录与回环 S3 恢复均通过，核对错误口令、实例隔离、保留预演、模拟部分上传、全库读取和重启后查询。rclone 尝试移除非空前缀时记录了目录非空提示，归档列表与完整性校验均符合预期。未接入外部 S3 或生产采集系统。

### Web 真实 P0 纵向链路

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

验收定位并修复三项真实问题。构建期预渲染将 fixture 固化，现将工作区和登录页设为动态路由。登录按钮未提交表单，现显式设置 `type="submit"` 并在交换成功后清空令牌输入。中文路径未解码便传入 gRPC，现对路径段单次解码并拒绝非法分隔符、空段与点路径。九项真实用例均覆盖修复后的路径。

另行执行 Web typecheck、ESLint 和 fixture 全回归。fixture 为 69 项通过、27 项 live opt-in 跳过，后者是九项真实套件在三个视口的常规跳过，真实验收已由上述独立入口全部执行。

本次结论只适用于本地单用户、SQLite、单 Web 副本、基本 SSE 与上述 P0 路径。reader/outsider 权限矩阵、通知持久化与轮询、Issue 创建/状态变更、SSE 断线恢复/撤权/压力、PostgreSQL Web 集成、生产 Ingress 和真实集群安装/升级回滚均未验收。本轮未重建容器镜像，未发布或部署。准备方法与已有隔离实例配置见 [Web README](../web/README.md)。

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

- `cargo test --workspace --locked --offline` 通过 61 个集成测试和 10 个单元测试。格式、全工作区严格 Clippy、Rust 文档构建与本机 release 构建通过。
- [PostgreSQL 回归脚本](../packaging/check-postgres.sh)通过 40 个场景，包含 PostgreSQL 同引擎恢复及与 SQLite 双向恢复。[看板场景](../tests/scenarios/projects.rs)在恢复后核对迭代、卡片顺序、备注和保存查询，重新执行查询并读取真实文件命中。
- [SQLite 升级测试](../tests/scenarios/hosting.rs)保留已有账号和仓库，分别从格式 5 和 7 开始，在第 7 和第 11 步制造表名冲突，确认建表和版本记录一并回滚。另在隔离的 PostgreSQL 实例上使用 `v1.2.0` 原始 SQL 建库。分别在第 7 和第 11 步制造冲突，均回滚至格式 5。排除冲突后连续两次执行迁移，确认格式 12、原用户和实例代次，离线校验通过。
- [客户端场景](../tests/scenarios/client.rs)使用真实 Git 验证首次导入失败、复用原仓库重试、批量导入、元数据冲突和其他推送抢先写入标签。另从 `v1.2.0` 标签源码离线构建旧服务端，确认新版 `og` 的首次导入、`--resume` 和批量重试均在拉取上游前提示升级。
- [历史导入和恢复场景](../tests/scenarios/history.rs)验证来源不符、同名作者、原编号与本地编号冲突、缺少父项、受限令牌、撤权、归档、重复导入和失败续传。导入的历史 MR 不能合并。SQLite、PostgreSQL 同库及双向恢复后复核讨论答案、Wiki 修订、私有和共享片段历史及来源映射。仓库元数据导出未包含个人片段。
- [讨论区](../tests/scenarios/forum.rs)、[Wiki](../tests/scenarios/wiki.rs)和[代码片段](../tests/scenarios/snippets.rs)通过真实进程验证检索、版本冲突、权限撤销、归档和只写令牌的响应边界。Wiki 多页快照导出核对正文、版本和清单。
- macOS ARM64 离线包解压后通过 31 项 SHA-256 校验和 53 个本地文档链接检查。独立协议重新编译出的描述符与包内文件逐字节一致。`grpcurl` 列出 150 个 RPC，较基线新增 48 个。
- 使用包内服务与 `og` 激活临时实例、建立两个仓库、执行文档中的 GitHub 和 JSONL 示例、采纳讨论答案、导出 Wiki 和协作元数据、通过 `og api` 读取 Wiki。重启后复核跨仓卡片、迭代、个人查询、共享片段、已采纳答案和导入去重，停机校验通过。
- actionlint、ShellCheck、Helm lint 和两种数据库模式下的 Helm 渲染、Compose 配置解析通过。双架构镜像和 Linux 上的容器验收由标签工作流执行。本地未做 Linux 压力测试或生产部署。

## 1.2.0

- 工作区通过 20 项集成和 5 项单元测试。格式、严格 Clippy、actionlint、shellcheck 和 Helm lint 通过。独立验证未注册的 gRPC 服务返回 Unimplemented，适配器拒绝其他协议。
- 两个架构离线包各通过 19 项文件校验。从解压目录执行 Compose 激活、重建、停服校验和 Helm 渲染。AMD64 镜像通过 ARM64 主机仿真运行。
- 空库直接创建 OpenGit 表。异构数据库拒绝启动。现有格式重启和同格式备份还原均通过。
- macOS ARM64 上运行 Docker Compose v5.5.0。通过 TLS 激活和建仓。移除激活挂载，重建后可访问原仓库。
- 在独立的 kind Kubernetes v1.28.13 集群用 Helm v4.3.1 安装。通过激活、滚动更新、移除 Secret 和复用保留的 PVC。SSH 主机密钥摘要一致。
- 两种部署分别使用适配器克隆，用 HTTPS、SSH 查询 HEAD，提交号与克隆结果一致。集群使用本地存储和端口转发。未验证外部负载均衡器或第三方存储驱动。

## 1.1.0

### 发布前回归

- 使用 1.1.0 锁文件在 macOS ARM64 上交叉编译 Linux ARM64 和 AMD64。两个离线包各通过 11 项校验。使用本地 Ubuntu 24.04 基础层构建并通过镜像冒烟测试。AMD64 在本机仿真。actionlint、shellcheck 和 git diff --check 通过。
- 审查基线通过 15 项集成和 5 项单元测试。修复后 `cargo test --workspace --locked` 通过 18 项集成和 5 项单元测试。格式和严格 Clippy 检查通过。
- [故障测试](../tests/scenarios/failures.rs) 验证旧读事务期间的备份和数据库格式保护。[文件测试](../tests/scenarios/embedded.rs) 核对文件模式及分支拒写前后的对象数量。[客户端测试](../tests/scenarios/og.rs) 验证 Git 子进程的凭证边界。
- 下文保留开发阶段的测试环境和各次样本。正式产物以[发行页](https://github.com/zhubby/OpenGit/releases/tag/v1.1.0)及其 SHA256SUMS 为准。

### og 客户端验收

- [命令行旅程](../tests/scenarios/og.rs) 通过真实子进程激活、登录、建仓、克隆、推送和创建 MR。临时目录隔离两个账号。授权后批准 MR，撤权后票数归零。合并同步关闭 Issue。
- 验证令牌不进入登录输出、主机绑定、登录文件权限与失败保留。上传跨多个分块的附件，下载后逐字节核对，拒绝覆盖同名文件。
- 临时 CA 验证未知证书拒绝连接。指定 CA 后激活、克隆、登记并撤销 SSH 公钥、创建 Issue 和退出均通过。
- 加入 og 后工作区通过 15 项集成测试和 5 项单元测试。fmt、Clippy、actionlint、shellcheck 和 git diff --check 通过。两个 Linux 架构的离线包各通过 11 项文件校验。镜像内执行 og health 查询通过。

### 嵌入式 Git

- 开发版使用 git2 0.21.0 和捆绑的 libgit2 1.9.8。macOS ARM64 使用 Git 2.56.1 作为客户端。服务进程的 PATH 为空。
- `cargo test --locked --workspace` 通过 13 项集成测试和 3 项单元测试。fmt、Clippy 严格检查、actionlint、shellcheck 和 git diff --check 通过。
- [三协议互通](../tests/scenarios/native.rs) 覆盖 HTTP 克隆、SSH 推送、适配器读取、保护分支拒绝、公钥撤销和非回环明文拒绝。
- [嵌入式仓库测试](../tests/scenarios/embedded.rs) 覆盖锁冲突后重试、增量推送、附注标签、多引用、强推策略、浅克隆与补全历史。验证八种代码读取和 tar 内容。连续两次 GC 后用独立 Git 执行 fsck 并重新克隆。损坏 Pack 或索引尾部时 verify 失败。
- [协议测试](../crates/git-protocol/src/lib.rs) 验证截断、错误校验和与配额不足均不提交引用。隐藏引用不进入公告。按隐藏对象 ID 发起的直接拉取被拒绝。
- Linux ARM64 使用 Git 2.43.0 作为客户端。发行模式另跑 11 项集成测试。该测试容器缺少 OpenSSH 工具，跳过两项公钥场景。三种客户端的容器互通另行验证。

### 大仓库传输

- 在 Linux ARM64 容器中限制为 2 核和 2 GiB 内存。运行 [big_git](../tests/scenarios/budget.rs)。128 个 8 MiB 随机文件经 gRPC 适配器推送。克隆期间保留未消费的归档流。
- 首轮服务进程树 RSS 峰值 1080468 KiB，超过 1 GiB 门槛。调整 libgit2 窗口与缓存后按相同标准复测，峰值 321456 KiB。克隆提交一致。单次测试耗时 467.91 秒，包含造数和客户端操作。
- 大文件测试后调整了引用加锁和写意图的顺序。调整后复跑了常规测试和两种架构的镜像验证。未重跑十分钟协作负载。
