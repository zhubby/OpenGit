<!--
[INPUT]: og、opengit.v1、原生 Git 与可选适配器。
[OUTPUT]: 单机安装、激活和协作入口。
[POS]: 源码和离线包的共同使用说明。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 1.1.0

Rust 私有代码托管服务。单进程使用 SQLite 和独立 Git 裸仓库。管理接口通过 gRPC 提供。Git 客户端可选 HTTPS、SSH 或 gRPC 适配器。无网页和 REST 管理接口。
支持组织、团队、仓库、代码、Issue、MR、评审、外部检查、版本与附件、事件订阅、检索、通知和审计。

## 版本与安装

[旧版 1.0.0](https://github.com/zhubby/OpenGit/releases/tag/v1.0.0) 只支持 `odyssey://`。[下载 OpenGit 1.1.0](https://github.com/zhubby/OpenGit/releases/tag/v1.1.0) 可获取 Linux AMD64、ARM64 离线包、容器归档和 Protobuf 文件。升级前先停服备份。首次启动会迁移数据库，回退需要恢复旧备份。

```sh
docker pull ghcr.io/zhubby/opengit:1.1.0
```

新版使用 `opengit` 命令、`OPENGIT_*` 配置和 `opengit.v1.OpenGit` 服务。旧客户端保留原 gRPC 路径。升级容器时把原数据卷挂到 `/var/lib/opengit`，详见[升级说明](docs/operations.md#从-odyssey-升级)。

## 本机启动

服务端内置 git2 和 libgit2，无需安装 Git、SSH 服务或外部钩子。客户端使用标准 Git。使用 gRPC 远端时需要额外安装适配器。
运行预编译包时先核对 `SHA256SUMS`，将解包后的 `bin` 加入 PATH。
从源码构建还需 Rust 2024 工具链、C 编译器、pkg-config 和支持 proto3 optional 的 protoc。集成测试需要 Git、OpenSSH 客户端和 ssh-keygen。源码构建使用以下命令。

```sh
cargo build --workspace --locked --release --bins
export PATH="$PWD/target/release:$PATH"
```

首次启动前用密钥管理工具生成至少 32 字节的随机激活密钥。仅向服务和首次激活的客户端注入 `OPENGIT_BOOTSTRAP`。默认数据目录为当前目录下的 `data`。使用专用非特权用户。

```sh
umask 077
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

确保 PATH 包含 `git-remote-opengit`。旧地址 `odyssey://` 可通过兼容适配器继续使用。环境变量令牌只发送给 OPENGIT_HOST 指定的主机。

```sh
git clone "opengit://$OPENGIT_HOST/alice/demo"
```

三种方式使用相同的仓库授权、写入锁、配额和默认分支保护。

## 接入与验证

- [接口契约](proto/opengit.proto) 定义请求、响应和流式帧。离线包的 `proto/opengit.protoset` 可直接供 grpcurl 使用。[兼容说明](docs/compatibility.md) 解释权限、合并条件和当前限制。
- [运维说明](docs/operations.md) 包含 TLS、容器、备份、恢复和升级步骤。
- 源码仓库准备 OpenSSH 客户端和 ssh-keygen。运行 `cargo test --workspace --locked` 和 `cargo clippy --workspace --locked --all-targets -- -D warnings`。Linux 重型验证单独运行 `cargo test --locked --test journeys -- --ignored --nocapture --test-threads=1`。
