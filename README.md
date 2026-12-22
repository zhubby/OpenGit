<!--
[INPUT]: og、opengit.v1、原生 Git 与可选适配器。
[OUTPUT]: Go SDK、安装、账号密码、初始管理员、默认集群入口、激活、GitHub/GitLab 导入、镜像、协作、Webhook、备份、队列、指标和独立 Web 入口。
[POS]: 源码和离线包的共同使用说明。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit

Rust 私有代码托管服务。正式部署使用 PostgreSQL，单机快速部署使用 SQLite。Git 仓库由内嵌 libgit2 管理。管理接口通过 gRPC 提供。Git 客户端可选 HTTPS、SSH 或 gRPC 适配器。服务端不提供网页和 REST 管理接口。
支持组织、团队、仓库、代码、Issue、MR、评审、外部检查、版本与附件、事件订阅、检索、通知和审计。

1.7 开发版支持[从 GitHub 或 GitLab 导入仓库](docs/imports.md)。管理员启用导入进程后，从仓库列表进入导入页，检查分支、标签、notes 和历史 LFS 对象，再确认创建私有仓库。可选迁移 Issue、PR/MR 和评论。私有来源只支持保存在本人凭证管理中的 Token。

## 1.7 开发版

Go 项目可使用独立的 [OpenGit Go SDK](sdk/go/README.md)。SDK 提供完整的 gRPC 接口，默认启用 TLS，支持按请求指定令牌。

本工作区默认部署到 `codehub-release` 集群的 `opengit` 命名空间，Web 通过 Tailscale 访问。入口与运维命令见[默认集群环境](docs/cluster.md)，本机测试实例和数据已清理。

源码中的 `web/` 目录提供独立的交互原型和 Node BFF，启动与测试步骤见 `web/README.md`。页面默认使用本地样例，配置 OpenGit gRPC 后可启用 P0 服务端路由，实例管理员可访问真实健康与审计页面，权限及数据口径见[管理员访问](docs/auth.md#web-管理员访问)。Web 镜像和 Helm Chart 位于 `web/Dockerfile` 与 `deploy/helm/opengit-web`。

源码版本为 `1.7.0-dev`，下方下载和部署模板仍使用稳定版 1.6.1。开发版可[查看和重试排队合并](docs/queue.md)，在 PostgreSQL 上[并行写入不同仓库](docs/concurrency.md)，在[在线备份](docs/operations.md#在线备份)复制阶段继续写入。运维主机可选用[加密归档](docs/archive.md)与[指标导出](docs/metrics.md)。数据库格式为 15，包含账号密码摘要、本人语言偏好和 Webhook，1.6.1 的格式 11 会自动升级。

## 1.6.1 修复

合并队列会继续检查排在待审批项和失败项之后的请求。新版 og 能[分段读取大型评审](docs/reviews.md)，[轮换 CI 服务令牌](docs/policy.md)时同步切换必需检查的签发人。升级后请使用新版 og 轮换，更新 CI 凭据并重跑检查。

### 1.6.0 回顾

实例管理员可用 `og admin backup` 创建[在线备份](docs/operations.md#在线备份)，用 `og admin monitor` 查看请求、磁盘与维护结果。支持逐仓[巡检与自动 GC](docs/upkeep.md)，定时任务默认关闭。误操作后可停服[预演并恢复单个仓库](docs/restore-repo.md)，保留当前权限。

### 1.5.0 回顾

跨仓 MR 作者可主动发布新的 Fork 快照。[评审历史](docs/reviews.md)按版本汇总评审决定和行内讨论，`og mr status` 说明哪些 CODEOWNERS 规则仍待批准。参见[跨仓更新与变基合并](docs/cli.md#跨仓更新与变基合并)。

### 1.4.0 回顾

使用 [镜像预演与批量导出](docs/mirrors.md) 核对引用变更，按清单导出 Git 与协作元数据。管理员可以[轮换部署密钥、查询生效规则](docs/policy.md)，集成方可以用客户端筛选和重投 Webhook。

1.7 开发版的仓库管理员可进入 **仓库设置 → Webhooks → 添加 Webhook**，填写接收地址、签名密钥并保留默认的 `push`。服务端会在引用更新后自动投递，页面可刷新结果。内网地址放行、验签及重试见 [Webhook 指南](docs/webhooks.md)。

### 1.3.0 回顾

本版新增[跨仓项目与迭代](docs/projects.md)、[代码索引和个人保存查询](docs/discovery.md)，以及首次 Git 推送失败后的 [导入重试](docs/cli.md#批量导入导出和镜像)。仓库成员可以使用[讨论区](docs/forum.md)、[Wiki](docs/wiki.md)和[代码片段](docs/snippets.md)。管理员可从 GitHub 离线数据或 JSONL [导入协作历史](docs/history.md)。

[下载 OpenGit 1.6.1](https://github.com/zhubby/OpenGit/releases/tag/v1.6.1)，配套使用同版本服务和客户端。1.6.1 沿用格式 11。从 1.2.0 升级前先[停服备份](docs/database.md)，数据库会从格式 5 顺序升级到格式 11。升级到 1.7 开发版时会追加格式 12 的合并队列退避、格式 13 的账号密码、格式 14 的语言偏好与格式 15 的 Webhook 迁移。

## 部署

使用[部署指南](docs/deploy.md)启动 [Docker Compose](deploy/compose.yaml) 或 [Helm Chart](deploy/helm/opengit/Chart.yaml)。两者均支持两种存储模式并启用 TLS。多架构镜像为 `ghcr.io/zhubby/opengit:1.6.1`，支持 Linux AMD64 和 ARM64。

| 部署方式 | 元数据 | 应用数据 |
|---|---|---|
| 单机快速部署（默认） | SQLite WAL | `OPENGIT_DATA` 内的 `meta.db`、仓库、LFS、附件和 SSH 主机密钥 |
| 正式部署 | 独立 PostgreSQL 数据库 | 同一持久卷上的仓库、LFS、附件、SSH 主机密钥和数据库配对标识 |

新实例使用空目录。从 OpenGit 格式 1 开始支持连续升级，启动自动迁移，也可以先停服执行 `opengit migrate`。切换数据库请按[升级和迁移说明](docs/database.md)备份并恢复到新目录。使用 `opengit`、`OPENGIT_*` 和 `opengit.v1.OpenGit`，Git 适配器为 `git-remote-opengit`。

## 本机启动

服务端内置 git2 和 libgit2，无需安装 Git、SSH 服务或外部钩子。客户端使用标准 Git。使用 gRPC 远端时需要额外安装适配器。
运行预编译包时先核对 `SHA256SUMS`，将解包后的 `bin` 加入 PATH。
从源码构建还需 Rust 2024 工具链、C 编译器、pkg-config 和支持 proto3 optional 的 protoc。集成测试需要 Git、Git LFS、OpenSSH 客户端和 ssh-keygen。源码构建使用以下命令。

```sh
cargo build --workspace --locked --release --bins
export PATH="$PWD/target/release:$PATH"
```

1.7 开发版首次启动创建 `opengit/opengit` 初始管理员，可通过 Web 登录并在 Account security 修改密码。默认密码公开，远程使用前务必更换。已有同名身份保持原权限和凭据。详见[登录与注册](docs/auth.md)。

旧激活流程可选，使用时先用密钥管理工具生成至少 32 字节的随机激活密钥，仅向服务和首次激活的客户端注入 `OPENGIT_BOOTSTRAP`。稳定版 1.6.1 仍按此流程激活。默认数据目录为当前目录下的 `data`。使用专用非特权用户。

```sh
umask 077
export OPENGIT_DATABASE=sqlite OPENGIT_DATA="$PWD/data"
export OPENGIT_GIT_HTTP_LISTEN=127.0.0.1:8080
export OPENGIT_GIT_SSH_LISTEN=127.0.0.1:2222
opengit
```

## 使用 og 客户端

在另一个终端运行。首次激活使用与服务端相同的密钥。已有账号使用 `og auth login --with-token < /secure/token`。以下示例仅限本机回环。

```sh
export OPENGIT_HOST=127.0.0.1:50051
export OPENGIT_PLAINTEXT=1
og auth activate alice
unset OPENGIT_BOOTSTRAP
og auth status
og repo create demo --add-readme
og issue create -R alice/demo -t "完善文档"
og issue list -R alice/demo --json
og repo clone alice/demo
```

激活只成功一次。重启服务时移除激活密钥。og 在本机以 0600 权限保存明文令牌。Git 适配器按主机复用登录。完整流程见 [og 命令指南](docs/cli.md)。远程 TLS 配置见[运维说明](docs/operations.md)。

## 选择一种 Git 接入方式

### HTTP 或 HTTPS

使用账号登录名，密码输入个人访问令牌。请用受信任的 Git 凭证助手保存令牌。明文仅限回环地址。

```sh
git clone http://alice@127.0.0.1:8080/alice/demo.git
# 远程部署示例
git clone https://git.example.com:8443/alice/demo.git
```

### SSH

先登记自己的 Ed25519 公钥。下面沿用本机激活示例的环境变量。私钥只留在客户端。首次连接前按运维说明核对服务器主机指纹。

```sh
og ssh-key add "$HOME/.ssh/id_ed25519.pub" -t laptop
git clone ssh://git@127.0.0.1:2222/alice/demo.git
```

使用标准 22 端口时也可以执行 `git clone git@git.example.com:alice/demo.git`。

### gRPC 适配器

确保 PATH 包含 `git-remote-opengit`。环境变量令牌只发送给 OPENGIT_HOST 指定的主机。

```sh
git clone "opengit://$OPENGIT_HOST/alice/demo"
```

三种方式使用相同的仓库授权、写入锁、配额和默认分支保护。

## 接入与验证

- [接口契约](proto/opengit.proto) 定义请求、响应和流式帧。离线包的 `proto/opengit.protoset` 可直接供 grpcurl 使用。[兼容说明](docs/compatibility.md) 解释权限、合并条件和当前限制。
- [运维说明](docs/operations.md) 包含 TLS、容器、备份和恢复步骤。
- 源码仓库准备 OpenSSH 客户端和 ssh-keygen。运行 `cargo test --workspace --locked` 和 `cargo clippy --workspace --locked --all-targets -- -D warnings`。Linux 重型验证单独运行 `cargo test --locked --test journeys -- --ignored --nocapture --test-threads=1`。
