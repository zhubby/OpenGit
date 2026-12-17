<!--
[INPUT]: 服务环境变量、维护子命令和安装包。
[OUTPUT]: 单节点启动、升级、备份与恢复步骤。
[POS]: 供主机保管人执行，密钥不进入仓库和命令参数。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 单机运维

## 安装与访问

使用独立 Unix 用户和本地 SSD。仅服务账号可以写数据目录。目录需要可靠的本地锁、原子改名和符号链接。禁止共享多写和网络盘。首次启动见 [README](../README.md)。

| 配置 | 含义 |
|---|---|
| ODYSSEY_DATA | 数据目录，默认 data。安装包更新时保持路径不变 |
| ODYSSEY_LISTEN | 默认 127.0.0.1:50051。远程使用明确的 IP 与端口 |
| ODYSSEY_CERT、ODYSSEY_KEY | PEM 证书链和私钥文件路径。非回环监听必须同时提供 |
| ODYSSEY_BOOTSTRAP | 空库一次性激活密钥。至少 24 字节，建议使用 32 字节以上随机值 |
| ODYSSEY_RECOVERY_TOKEN | 离线恢复时注入新的高熵令牌，至少 32 字节，有效 24 小时 |
| ODYSSEY_CA | 客户端额外信任的 CA 文件。远程连接保持证书校验 |
| ODYSSEY_HOST、ODYSSEY_TOKEN | 适配器环境凭证与目标主机绑定。未设置令牌时调用 Git 凭证助手 |
| ODYSSEY_PLAINTEXT | 仅本机测试设为 1。远程部署移除此变量 |

管理员用 Stats 查询容量、数据库版本、事件和实例代次。Health 不返回业务信息。监控磁盘余量、进程 RSS 和健康检查。每仓默认 10 GiB，可由具备仓库管理权限的实例管理员通过 UpdateRepository 修改。建议保留最大单次上传、打包与备份所需空间。

## 生成离线包与容器

GitHub Actions 在 Ubuntu 24.04 的 AMD64 和 ARM64 运行器分别构建。目标主机使用 Ubuntu 24.04 或兼容的 glibc 和 Git。AMD64 离线包使用 x86_64，ARM64 使用 aarch64。包内含服务、适配器、协议、文档和镜像构建文件。

从发行页下载所需文件和 SHA256SUMS。在只存放本版下载文件的目录执行 `sha256sum --ignore-missing -c SHA256SUMS`。确认所需文件均通过校验。安装容器时在线拉取镜像，或离线导入对应架构的归档。

```sh
docker pull ghcr.io/zhubby/odyssey:1.0.0
docker tag ghcr.io/zhubby/odyssey:1.0.0 odyssey:1.0.0
```

离线导入示例使用 ARM64。AMD64 主机把命令中的 arm64 替换为 amd64。

```sh
docker load -i odyssey-1.0.0-linux-arm64.docker.tar.gz
docker tag odyssey:1.0.0-arm64 odyssey:1.0.0
```

自行构建时，在 Linux 源码目录执行下列命令。示例使用 x86_64。

```sh
cargo build --locked --release --bins --target x86_64-unknown-linux-gnu
sh packaging/bundle.sh x86_64-unknown-linux-gnu
tar -xzf target/odyssey-1.0.0-x86_64-unknown-linux-gnu.tar.gz
cd odyssey-1.0.0-x86_64-unknown-linux-gnu
shasum -a 256 -c SHA256SUMS
docker build -f Containerfile -t odyssey:1.0.0 .
```

默认镜像构建需要拉取 Ubuntu 24.04 和 Git。断网构建用 `--build-arg RUNTIME=本地镜像名` 选择已含 Git 和 CA 的可信 Ubuntu 兼容镜像。运行环境无需访问公网。

容器以 UID 65532 运行。使用持久卷并挂载可读的 TLS 文件。将首次启动密钥通过私有环境注入。激活后移除此变量。

```sh
docker run --rm -p 50051:50051 -v odyssey:/var/lib/odyssey \
  -v "$PWD/tls:/tls:ro" -e ODYSSEY_LISTEN=0.0.0.0:50051 \
  -e ODYSSEY_CERT=/tls/cert.pem -e ODYSSEY_KEY=/tls/key.pem \
  -e ODYSSEY_BOOTSTRAP odyssey:1.0.0
```

## 停服备份与恢复

以下命令对 `ODYSSEY_DATA` 指向的实例执行。先断开长流并停服。备份和恢复的目标目录都必须尚不存在。使用专用加密磁盘，备份本身是明文。只从受信来源恢复，单独保护清单和加密密钥。

1. 执行 `odyssey verify` 检查 SQLite、外键、Git 和附件。执行 `odyssey backup 备份路径`。这会核对未决变更、完成 WAL 检查点、复制三个存储并生成摘要清单。
2. 把整份备份转移到独立介质。恢复前注入新 `ODYSSEY_RECOVERY_TOKEN`。把 `ODYSSEY_DATA` 指向新的不存在的目录，执行 `odyssey restore 备份路径`。恢复拒绝校验不通过的数据。
3. 执行 `odyssey verify`。先仅绑定回环地址。使用恢复令牌通过 MintToken 生成新的个人令牌，再撤销恢复令牌。恢复将失效旧令牌、邀请和事件游标。复核离职成员与备份后的权限变动。
4. 停服后按用户分别注入不同的恢复令牌，执行 `odyssey recover-user 用户名`。遗失管理员令牌时执行 `odyssey recover-admin`。两者都会撤销该账号的现有令牌。通过安全渠道交付新令牌。重建 CI 令牌，并修改必需检查中的令牌 ID。
5. 停服执行 `odyssey allow-remote`，再启用远程 TLS。恢复失败时保留原实例，禁止拼接不同时间点的数据库和仓库。

升级前备份并在独立目录演练。迁移在启动事务内运行。旧程序拒绝更高数据库版本。回退要恢复程序与整份备份。软删除保留至少七天，过期后显式 PurgeRepository。停服执行 `odyssey gc` 回收孤立仓库和附件，检查并打包有效仓库。
