<!--
[INPUT]: 实例进程、Git 和 og 命令、协作历史、在线备份、单仓恢复、自动巡检、数据库迁移、跨引擎恢复、容器和构建输出。
[OUTPUT]: OpenGit 验收证据及适用边界。
[POS]: 区分交付、实测与待验证项，供发布检查使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 本地验收

## 1.6.1

macOS ARM64 上 78 个进程集成测试、11 个单元测试和 61 个 PostgreSQL 与跨引擎场景通过。先在旧实现复现前 64 项待审批和单项无法快进造成的队列阻塞，再验证两个数据库的跨仓进度。另测超大评审续读、正文空字符、跨段回复、撤权、CI 轮换确认前拒绝、撤销失败回滚和新令牌重新上报。

格式、严格 Clippy、Rust 文档、release 构建、actionlint、Compose 配置和 Helm 严格检查通过。修复离线指南中的协议链接后，解压校验 37 个文件和 91 个相对链接。描述符重编译一致，159 个 RPC，核对 1.3.0 至 1.6.0 的既有声明。两种数据库从 1.5.0 经 1.6.0 升级，三个版本客户端可读旧评论。在线备份、单仓预演与替换、另一仓写入保留、编号、GC 和停服校验通过。Linux 镜像与发布附件另由标签工作流验证。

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
- [SQLite 升级测试](../tests/scenarios/hosting.rs)保留已有账号和仓库，分别从格式 5 和 7 开始，在第 7 和第 11 步制造表名冲突，确认建表和版本记录一并回滚。另在隔离的 PostgreSQL 实例上使用 `v1.2.0` 原始 SQL 建库。分别在第 7 和第 11 步制造冲突，均回滚至格式 5。排除冲突后连续两次执行迁移，确认格式 11、原用户和实例代次，离线校验通过。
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
