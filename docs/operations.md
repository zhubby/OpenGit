<!--
[INPUT]: 服务环境变量、维护子命令和安装包。
[OUTPUT]: 单节点启动、升级、备份与恢复步骤。
[POS]: 供主机保管人执行，密钥不进入仓库和命令参数。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 单机运维

## 安装与访问

使用独立 Unix 用户和本地 SSD。仅服务账号可以写数据目录。目录需要可靠的本地锁、原子改名和硬链接。禁止共享多写和网络盘。首次启动见 [README](../README.md)。

| 配置 | 含义 |
|---|---|
| OPENGIT_DATA | 数据目录，默认 data。安装包更新时保持路径不变 |
| OPENGIT_LISTEN | 默认 127.0.0.1:50051。远程使用明确的 IP 与端口 |
| OPENGIT_GIT_HTTP_LISTEN | 可选 Git Smart HTTP 地址。默认关闭。示例 127.0.0.1:8080 |
| OPENGIT_GIT_SSH_LISTEN | 可选 Git SSH 地址。默认关闭。示例 0.0.0.0:2222 |
| OPENGIT_CERT、OPENGIT_KEY | PEM 证书链和私钥文件路径。gRPC 与 Git HTTP 共用。两者非回环监听必须启用 TLS |
| OPENGIT_BOOTSTRAP | 空库一次性激活密钥。至少 24 字节，建议使用 32 字节以上随机值 |
| OPENGIT_RECOVERY_TOKEN | 离线恢复时注入新的高熵令牌，至少 32 字节，有效 24 小时 |
| OPENGIT_CA | 客户端额外信任的 CA 文件。远程连接保持证书校验 |
| OPENGIT_HOST、OPENGIT_TOKEN | og 与 Git 适配器的环境凭证。令牌绑定目标主机 |
| OPENGIT_CONFIG_DIR | og 登录文件目录。使用绝对路径。详见 [og 指南](cli.md) |
| OPENGIT_PLAINTEXT | og 与适配器仅本机测试设为 1。远程部署移除此变量 |

管理员用 Stats 查询容量、数据库版本、事件和实例代次。Health 不返回业务信息。监控磁盘余量、进程 RSS 和健康检查。每仓默认 10 GiB，可由具备仓库管理权限的实例管理员通过 UpdateRepository 修改。建议保留最大单次上传、打包与备份所需空间。

## 从 Odyssey 升级

- 停服并备份旧实例。将启动命令和维护命令改为 `opengit`。原生安装沿用同一数据目录。服务端按项优先读取 `OPENGIT_*`，缺省时读取对应的 `ODYSSEY_*`。
- 容器默认目录为 `/var/lib/opengit/data`。原卷若挂载在 `/var/lib/odyssey`，改用 `-v odyssey:/var/lib/opengit` 复用同一个卷。若卷名不同，替换为实际卷名。首次启动前确认原卷内有 `data/meta.db`。
- 新仓库地址使用 `opengit://`。旧地址使用随包的 `git-remote-odyssey`。旧地址未设置任何新版客户端变量时使用整组旧配置。避免混用两套主机、令牌和 CA 设置。
- 新 MR 引用位于 `refs/opengit/mr/`。读取和校验仍识别 `refs/odyssey/mr/`。不改写历史提交。

## 原生 Git 与密钥

- 只配置 gRPC 时保留单端口部署。配置证书后 Git HTTP 监听器使用 HTTPS。仅 Git HTTP 端口支持 Git Smart HTTP。远程访问时客户端应验证主机名与 CA。
- SSH 始终使用 git 账号，以签名公钥识别真实用户。首次启用 SSH 时自动生成 `<数据目录>/ssh_host_ed25519_key`。用 `ssh-keygen -yf 主机私钥路径 | ssh-keygen -lf -` 获取指纹，通过受信渠道分发。主机私钥随数据卷持久化，不进入应用备份。另行加密保管。换机时停服恢复主机私钥，或向用户分发新的可信指纹。
- 使用 AddSshKey 登记 OpenSSH 公钥。ListSshKeys 返回 id 和 SHA-256 指纹。通过 DeleteSshKey 撤销 id。禁用账号或离线重置账号时删除其公钥。实例恢复后所有用户须重新登记。服务不接受密码登录 SSH。
- 1.1.0 增加第三个 SQLite 迁移。先用原版程序备份。首次启动自动迁移。回退时使用升级前的备份和原程序。
- 源码根目录执行 `protoc -I proto --include_imports --include_source_info --descriptor_set_out=opengit.protoset proto/opengit.proto` 可单独生成描述符。离线包直接使用 `grpcurl -plaintext -protoset proto/opengit.protoset 127.0.0.1:50051 opengit.v1.OpenGit/Health` 检查回环实例。

## 生成离线包与容器

GitHub Actions 在 Ubuntu 24.04 的 AMD64 和 ARM64 运行器分别构建。目标主机使用 Ubuntu 24.04 或兼容的 glibc 和 zlib。服务与维护命令均内置 libgit2。AMD64 离线包使用 x86_64，ARM64 使用 aarch64。包内含服务、og、适配器、协议、文档和镜像构建文件。

[旧版 1.0.0](https://github.com/zhubby/OpenGit/releases/tag/v1.0.0) 仍使用原名称。[OpenGit 1.1.0](https://github.com/zhubby/OpenGit/releases/tag/v1.1.0) 提供镜像归档和离线包。也可使用 `docker pull ghcr.io/zhubby/opengit:1.1.0`。使用离线包前，核对 SHA256SUMS 中的文件摘要。

自行构建时，在 Linux 源码目录执行下列命令。示例使用 x86_64。

```sh
cargo build --workspace --locked --release --bins --target x86_64-unknown-linux-gnu
sh packaging/bundle.sh x86_64-unknown-linux-gnu
tar -xzf target/opengit-1.1.0-x86_64-unknown-linux-gnu.tar.gz
cd opengit-1.1.0-x86_64-unknown-linux-gnu
shasum -a 256 -c SHA256SUMS
docker build -f Containerfile -t opengit:1.1.0 .
```

默认镜像仅需 Ubuntu 24.04 基础层。构建期间无需安装软件包。断网构建用 `--build-arg RUNTIME=本地镜像名` 指定可信 Ubuntu 兼容镜像。新镜像的冒烟测试检查系统中没有 git 命令。

容器以 UID 65532 运行。使用持久卷并挂载可读的 TLS 文件。将首次启动密钥通过私有环境注入。激活后移除此变量。

```sh
docker run --rm -p 50051:50051 -p 8443:8443 -p 2222:2222 -v opengit:/var/lib/opengit \
  -e OPENGIT_GIT_HTTP_LISTEN=0.0.0.0:8443 -e OPENGIT_GIT_SSH_LISTEN=0.0.0.0:2222 \
  -v "$PWD/tls:/tls:ro" -e OPENGIT_LISTEN=0.0.0.0:50051 \
  -e OPENGIT_CERT=/tls/cert.pem -e OPENGIT_KEY=/tls/key.pem \
  -e OPENGIT_BOOTSTRAP opengit:1.1.0
```

## 对象存储与维护

- 每仓保留标准 SHA-1 裸仓库。升级后原 hooks 目录不再参与鉴权。保留旧版备份即可回退。不要在运行时用外部命令改写引用。
- 接收区位于裸仓库下。服务持有实例锁时清理上次中断的专用隔离目录。推送失败后检查 pending 和实际引用。不要删除待核对日志。
- `verify` 核对 HEAD、引用、对象内容、可达关系、Pack 和索引摘要。仓库使用独立对象库。拒绝外部 alternates。发现异常时保留现场，从已核验的备份恢复。
- `gc` 停服运行。先做备份并预留新包空间。保留引用、内部 MR 引用和现存引用日志所指的对象。回收不可达对象没有宽限期。新包独立读回通过后才替换旧包。

## 停服备份与恢复

以下命令对 `OPENGIT_DATA` 指向的实例执行。先断开长流并停服。备份和恢复的目标目录都必须尚不存在。使用专用加密磁盘，备份本身是明文。只从受信来源恢复，单独保护清单和加密密钥。

1. 执行 `opengit verify` 检查 SQLite、外键、Git 和附件。执行 `opengit backup 备份路径`。这会核对未决变更，通过 SQLite 备份接口保存含 WAL 已提交事务的快照，复制裸仓库和附件并生成摘要清单。
2. 把整份备份转移到独立介质。恢复前注入新 `OPENGIT_RECOVERY_TOKEN`。把 `OPENGIT_DATA` 指向新的不存在的目录，执行 `opengit restore 备份路径`。恢复拒绝校验不通过的数据。
3. 执行 `opengit verify`。先仅绑定回环地址。使用恢复令牌通过 MintToken 生成新的个人令牌，再撤销恢复令牌。恢复将失效旧令牌、邀请和事件游标。复核离职成员与备份后的权限变动。
4. 停服后按用户分别注入不同的恢复令牌，执行 `opengit recover-user 用户名`。遗失管理员令牌时执行 `opengit recover-admin`。两者都会撤销该账号的现有令牌。通过安全渠道交付新令牌。重建 CI 令牌，并修改必需检查中的令牌 ID。
5. 停服执行 `opengit allow-remote`，再启用远程 TLS。恢复失败时保留原实例，禁止拼接不同时间点的数据库和仓库。

升级前备份并在独立目录演练。迁移在启动事务内运行。旧程序拒绝更高数据库版本。回退要恢复程序与整份备份。软删除保留至少七天，过期后显式 PurgeRepository。停服执行 `opengit gc` 回收孤立仓库和附件，检查并打包有效仓库。
