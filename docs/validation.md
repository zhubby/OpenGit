<!--
[INPUT]: 实例进程、Git 命令、容器、压力测试和构建输出。
[OUTPUT]: OpenGit 验收证据及适用边界。
[POS]: 区分交付、实测与待验证项，供发布检查使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 本地验收

## 1.2.0-dev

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
