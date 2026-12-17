<!--
[INPUT]: 实例进程、Git 命令、容器、压力测试和构建输出。
[OUTPUT]: 1.1.0 与 1.0.0 验收证据及适用边界。
[POS]: 区分交付、实测与待验证项，供发布检查使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 本地验收

## 1.1.0

### 发布前回归

- 使用 1.1.0 锁文件在 macOS ARM64 上交叉编译 Linux ARM64 和 AMD64。两个离线包各通过 11 项校验。使用本地 Ubuntu 24.04 基础层构建并通过镜像冒烟测试。AMD64 在本机仿真。actionlint、shellcheck 和 git diff --check 通过。
- 审查基线通过 15 项集成和 5 项单元测试。修复后 `cargo test --workspace --locked` 通过 18 项集成和 5 项单元测试。格式和严格 Clippy 检查通过。
- [故障测试](../tests/scenarios/failures.rs) 验证旧读事务期间的备份和新数据库版本保护。[文件测试](../tests/scenarios/embedded.rs) 核对文件模式及分支拒写前后的对象数量。[客户端测试](../tests/scenarios/og.rs) 验证 Git 子进程的凭证边界。
- 下文保留开发阶段的测试环境和各次样本。正式产物以[发行页](https://github.com/zhubby/OpenGit/releases/tag/v1.1.0)及其 SHA256SUMS 为准。

### og 客户端验收

- [命令行旅程](../tests/scenarios/og.rs) 通过真实子进程激活、登录、建仓、克隆、推送和创建 MR。临时目录隔离两个账号。授权后批准 MR，撤权后票数归零。合并同步关闭 Issue。
- 验证令牌不进入登录输出、主机绑定、登录文件权限与失败保留。上传跨多个分块的附件，下载后逐字节核对，拒绝覆盖同名文件。
- 临时 CA 验证未知证书拒绝连接。指定 CA 后激活、克隆、登记并撤销 SSH 公钥、创建 Issue 和退出均通过。
- 加入 og 后工作区通过 15 项集成测试和 5 项单元测试。fmt、Clippy、actionlint、shellcheck 和 git diff --check 通过。两个 Linux 架构的离线包各通过 11 项文件校验。镜像内执行 og health 查询通过。

### OpenGit 更名验收

- 使用旧版 1.0.0 协议文件和旧环境变量启动兼容性测试。通过原路径激活账号并创建仓库。新旧远端克隆同一仓库，README 内容一致。停服校验通过。
- 更名后重新运行 16 项测试、fmt、Clippy、actionlint 和 shellcheck。全部通过。两个 Linux 架构的 OpenGit 离线包各通过 9 项文件校验。镜像均通过启动与停服测试。
- 下文的 4 MiB 跨协议、升级和大仓库数据来自更名前的开发版。

### 嵌入式 Git

- 开发版使用 git2 0.21.0 和捆绑的 libgit2 1.9.8。macOS ARM64 使用 Git 2.56.1 作为客户端。服务进程的 PATH 为空。
- `cargo test --locked --workspace` 通过 13 项集成测试和 3 项单元测试。fmt、Clippy 严格检查、actionlint、shellcheck 和 git diff --check 通过。
- [三协议互通](../tests/scenarios/native.rs) 覆盖 HTTP 克隆、SSH 推送、适配器读取、保护分支拒绝、公钥撤销和非回环明文拒绝。
- [嵌入式仓库测试](../tests/scenarios/embedded.rs) 覆盖锁冲突后重试、增量推送、附注标签、多引用、强推策略、浅克隆与补全历史。验证八种代码读取和 tar 内容。连续两次 GC 后用独立 Git 执行 fsck 并重新克隆。损坏 Pack 或索引尾部时 verify 失败。
- [协议测试](../crates/git-protocol/src/lib.rs) 验证截断、错误校验和与配额不足均不提交引用。隐藏引用不进入公告。按隐藏对象 ID 发起的直接拉取被拒绝。
- Linux ARM64 使用 Git 2.43.0 作为客户端。发行模式另跑 11 项集成测试。该测试容器缺少 OpenSSH 工具，跳过两项公钥场景。三种客户端的容器互通另行验证。

### 镜像与升级

- 两个 Linux 目标在 macOS 交叉编译。更名前的离线包各自通过 8 项 SHA-256 校验。容器从 1.0.0 发布镜像取出原始 Ubuntu 24.04 基础层，离线构建。验证 AMD64 和 ARM64 镜像中均无 git 命令，非特权启动、三端口监听、SIGTERM 和停服校验均通过。AMD64 在 ARM64 主机上仿真。
- 两个镜像均用临时 CA 和 grpcurl 加载包内描述符。激活账号、创建仓库、添加 Ed25519 公钥。通过 HTTPS 推送 4 MiB 随机文件。HTTPS、SSH、gRPC 适配器分别克隆，逐字节比对通过。三个副本均通过 git fsck --strict。OpenSSH 提示此次连接未协商后量子密钥交换。
- 两个架构均在 1.0.0 实例经适配器写入真实提交。停服 GC 后在原测试卷上切换到开发版。通过 HTTPS 克隆并比对内容，继续提交和推送，再次停服执行 verify、gc 和 verify。
- 该阶段仅验证本地开发版构建。正式版本的运行记录以 GitHub Actions 为准。

### 大仓库传输

- 在 Linux ARM64 容器中限制为 2 核和 2 GiB 内存。运行 [big_git](../tests/scenarios/budget.rs)。128 个 8 MiB 随机文件经 gRPC 适配器推送。克隆期间保留未消费的归档流。
- 首轮服务进程树 RSS 峰值 1080468 KiB，超过 1 GiB 门槛。调整 libgit2 窗口与缓存后按相同标准复测，峰值 321456 KiB。克隆提交一致。单次测试耗时 467.91 秒，包含造数和客户端操作。
- 大文件测试后调整了引用加锁和写意图的顺序。调整后复跑了常规测试和两种架构的镜像验证。未重跑十分钟协作负载。下方 1.0.0 数据只适用于旧版。

## 1.0.0 本地验收

2026-12-17。Rust 1.100.1、protoc 25.3、SQLite 3.54.1。
macOS arm64 使用 Git 2.56.1。Linux x86_64 容器使用 Git 2.39.5。
使用独立临时目录、生成客户端和真实 Git 子进程。没有访问生产仓库。

### 实施单元与证据

| 计划单元 | 已覆盖的主要行为 | 测试入口 |
|---|---|---|
| U01、U05、U06 | Git helper 握手、首次推送、克隆、增量拉取、越权拒绝、保护分支、代码读取和归档 | actual_git、stream_and_snapshot |
| U02、U07 | 实例锁、迁移、旧程序拒绝新库、恢复校验、损坏备份拒绝、未决合并幂等重放 | upgrade_and_damaged_backup、stale_approvals_conflict_and_replay |
| U03、U04 | 激活、邀请、团队、撤权、同名并发创建、令牌撤销、转移、归档和还原 | privileges_and_lifecycle、team_release_restore |
| U08、U09 | 共享编号、幂等创建、条件更新、事件续读、失效游标和 CI 上报权限 | stream_and_snapshot、team_release_restore |
| U10 | 行内讨论、审批、作者自批拒绝、过期审批、合并冲突、关联 Issue 关闭 | stale_approvals_conflict_and_replay、team_release_restore |
| U11、U12 | 标签保护、附件长度与摘要、恢复后下载、中文检索、已撤权通知、导出 | upgrade_and_damaged_backup、team_release_restore、stream_and_snapshot |
| U13 | 协作旅程、真实进程、Linux 资源测量、离线打包和容器启动 | journeys、budget、独立冒烟验证 |

- [正常旅程](../tests/journeys.rs) 与[异常场景](../tests/scenarios/failures.rs) 合计九项。macOS 上九项通过。早期断网 Linux 容器通过当时的六项。新增场景见[审查记录](review.md)。
- 独立 grpcurl 使用临时 CA 访问 TLS 实例，激活、查询 SQLite、建仓和 Git TLS 克隆均通过。
- Linux 发布包内七个文件的 SHA-256 校验通过。使用已含 Git 的本地 Debian 兼容镜像离线构建。非特权容器启动、SIGTERM 退出、停服 verify 通过。
- [发布工作流](../.github/workflows/ci.yml) 在两个原生 Linux 平台运行常规测试和镜像冒烟测试。正式产物摘要见[发行页](https://github.com/zhubby/OpenGit/releases/tag/v1.0.0)的 SHA256SUMS。按标签对应的 Actions 运行记录核对结果。

### 资源预算

[两项重型测试](../tests/scenarios/budget.rs) 单独运行。条件为本机虚拟化 Linux x86_64、2 vCPU、2 GiB、网络隔离、回环 gRPC、测试构建。数据用于开发期基线。长测之后调整了只读事务、双向传输和超时，最终包另做功能回归。

- 空库首次连接约 173 ms。独立空闲服务运行五分钟后 RSS 为 9852 KiB。
- 20 个账号、100 个仓库、10000 个工作项。10 个客户端在读取工作项和写入偏好之间按 9 比 1 切换。每次调用后等待 30 ms。持续 600 秒，109954 次成功，P95 为 88.545 ms。
- 128 个 8 MiB 随机文件，一次推送与一次不检出克隆。克隆时保留一个未消费的归档流。提交 ID 一致。按 100 ms 间隔采样服务和 Git 子进程，RSS 合计峰值 766216 KiB。

### 证据边界

- 只在独立目录恢复和模拟崩溃写入点。没有物理断电、真实满盘或异机灾备演练。未测外部网络和不同架构下的长时间负载。
- 本地 Linux 常规验证用测试构建。发布工作流另用优化构建。未在生产环境部署。
- 首版只提供 gRPC 和 Git 适配器。备份需停服。外部执行 CI。详细差异见[兼容说明](compatibility.md)。
