<!--
[INPUT]: odyssey.v1、服务端与 Git 适配器。
[OUTPUT]: 单机安装、激活和协作入口。
[POS]: 源码和离线包的共同使用说明。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Odyssey 1.0.0

Rust 私有代码托管服务。使用一个 gRPC 端口、SQLite 和独立 Git 裸仓库。无 Web、REST、SSH 服务。
支持组织、团队、仓库、代码、Issue、MR、评审、外部检查、版本与附件、事件订阅、检索、通知和审计。

## 下载安装

[1.0.0 发行页](https://github.com/zhubby/odyssey/releases/tag/v1.0.0) 提供 Linux AMD64、ARM64 的离线安装包、容器归档和 SHA256SUMS。容器镜像按主机架构选择版本。

```sh
docker pull ghcr.io/zhubby/odyssey:1.0.0
```

若 GHCR 限制读取，请使用有权限的账号登录，或下载发行页的镜像归档。容器对外监听需要 TLS，详见[运维说明](docs/operations.md)。

## 本机启动

准备 Git 2.38 以上版本。运行预编译包时先核对 `SHA256SUMS`，将解包后的 `bin` 加入 PATH。
从源码构建还需 Rust 2024 工具链、C 编译器和支持 proto3 optional 的 protoc。源码构建使用以下命令。

```sh
cargo build --locked --release --bins
export PATH="$PWD/target/release:$PATH"
```

首次启动前用密钥管理工具生成至少 32 字节的随机激活密钥。仅向服务和首次激活的客户端注入 `ODYSSEY_BOOTSTRAP`。默认数据目录为当前目录下的 `data`。使用专用非特权用户。

```sh
umask 077
odyssey
```

在另一个终端使用 grpcurl 和 jq 创建初始管理员。以下示例在源码或解包根目录执行，仅限回环地址。不要开启命令追踪。

```sh
export ODYSSEY_HOST=127.0.0.1:50051
export ODYSSEY_PLAINTEXT=1
ODYSSEY_TOKEN=$(jq -n '{login:"alice",secret:env.ODYSSEY_BOOTSTRAP}' |
  grpcurl -plaintext -import-path proto -proto odyssey.proto -d @ \
  "$ODYSSEY_HOST" odyssey.v1.Odyssey/Activate | jq -er .token)
export ODYSSEY_TOKEN
unset ODYSSEY_BOOTSTRAP
grpcurl -plaintext -import-path proto -proto odyssey.proto -expand-headers \
  -H 'authorization: Bearer ${ODYSSEY_TOKEN}' -d '{"name":"demo","readme":true}' \
  "$ODYSSEY_HOST" odyssey.v1.Odyssey/CreateRepository
git clone "odyssey://$ODYSSEY_HOST/alice/demo"
```

激活只成功一次。立即把返回令牌存入受信凭证库。重启时移除激活密钥。使用 Git 时确保 PATH 含 `git-remote-odyssey`。优先使用 Git credential helper，短期自动化使用绑定到精确主机的环境变量。

## 接入与验证

- [接口契约](proto/odyssey.proto) 定义请求、响应和流式帧。[兼容说明](docs/compatibility.md) 解释权限、合并条件和当前限制。
- [运维说明](docs/operations.md) 包含 TLS、容器、备份、恢复和升级步骤。
- 源码仓库运行 `cargo test --locked` 和 `cargo clippy --locked --all-targets -- -D warnings`。Linux 重型验证单独运行 `cargo test --locked --test journeys -- --ignored --nocapture --test-threads=1`。
