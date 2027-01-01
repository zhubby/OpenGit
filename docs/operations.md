<!--
[INPUT]: 服务环境变量、维护子命令和安装包。
[OUTPUT]: 单节点启动、部署覆盖与救援、监控、巡检、在线冻结、1.18.6 引用日志清理与备份重试、停服备份、自定义目录和 S3 的资源校验、恢复与版本回退、加密归档、Webhook 密钥管理、整库与单仓恢复步骤。
[POS]: 供主机保管人执行，密钥不进入仓库和命令参数。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 运维

## 安装与访问

使用独立 Unix 用户和本地 SSD。仅服务账号可以写数据目录。目录需要可靠的本地锁、原子改名和硬链接。禁止共享多写和网络盘。首次启动见 [README](../README.md)。

| 配置 | 含义 |
|---|---|
| OPENGIT_DATA | 数据目录，默认 data。安装包更新时保持路径不变 |
| OPENGIT_LISTEN | 默认 127.0.0.1:50051。远程使用明确的 IP 与端口 |
| OPENGIT_METRICS_LISTEN | 可选 Prometheus 指标地址。默认关闭。非回环监听必须启用与 gRPC 相同的 TLS |
| OPENGIT_GIT_HTTP_LISTEN | 可选 Git Smart HTTP 地址。默认关闭。示例 127.0.0.1:8080 |
| OPENGIT_GIT_SSH_LISTEN | 可选 Git SSH 地址。默认关闭。示例 0.0.0.0:2222 |
| OPENGIT_CERT、OPENGIT_KEY | PEM 证书链和私钥文件路径。gRPC、指标和 Git HTTP 共用。三者非回环监听必须启用 TLS |
| OPENGIT_TLS_PROFILES_DIR | Core 上可选的证书组目录，使用绝对路径，布局见[部署配置](upkeep.md#部署配置) |
| OPENGIT_IGNORE_NETWORK_OVERRIDES | 设为 1 后重启 Core，临时忽略保存的端口和证书组 |
| OPENGIT_BOOTSTRAP | 空库一次性激活密钥。至少 24 字节，建议使用 32 字节以上随机值 |
| OPENGIT_BOOTSTRAP_FILE | 首次初始化时读取 UTF-8 文件，去掉末尾换行。与 OPENGIT_BOOTSTRAP 二选一 |
| OPENGIT_RECOVERY_TOKEN | 离线恢复时注入新的高熵令牌，至少 32 字节，有效 24 小时 |
| OPENGIT_CA | 客户端额外信任的 CA 文件。远程连接保持证书校验 |
| OPENGIT_WEBHOOK_ALLOWED_ORIGINS | 默认额外允许源，管理员自定义列表优先，以英文逗号分隔。默认仅公网 HTTPS，内网及回环测试见 [Webhook 指南](webhooks.md) |
| OPENGIT_WEBHOOK_CA_FILE | 服务端为明确放行的 HTTPS 源额外信任的 PEM 格式根证书文件 |
| OPENGIT_HOST、OPENGIT_TOKEN | og 与 Git 适配器的环境凭证。令牌绑定目标主机 |
| OPENGIT_CONFIG_DIR | og 登录文件目录。使用绝对路径。详见 [og 指南](cli.md) |
| OPENGIT_PLAINTEXT | og 与适配器仅本机测试设为 1。远程部署移除此变量 |
| WEB_ORIGIN | Web BFF 的默认对外源，生产使用 HTTPS。保存的 Web 地址在重启后优先用于同源校验 |
| WEB_SESSION_KEY_FILE | Web 会话密钥文件，至少 32 字节 Base64，优先于环境变量 |
| WEB_SESSION_DB | Web 会话、游标及 Web 部署配置的持久 SQLite 路径 |
| WEB_DEPLOYMENT_IGNORE_ORIGINS | 设为 1 后重启 Web，临时忽略保存的对外地址，导入限制继续生效 |
| WEB_COOKIE_SECURE | 仅本地 HTTP 验收可设为 false，生产必须为 true |

管理员用 Stats 查询容量、数据库版本、事件和实例代次。Health 不返回业务信息。监控磁盘余量、进程 RSS 和健康检查。每仓默认 10 GiB，可由具备仓库管理权限的实例管理员通过 UpdateRepository 修改。建议保留最大单次上传、打包与备份所需空间。

## 实例格式

首次启动使用空目录。服务在同一事务内初始化数据库和激活密钥摘要。以后按顺序升级并检查迁移记录。详见[数据库模式、升级与恢复](database.md)。

使用 [Docker Compose 或 Helm](deploy.md) 时，将数据卷挂载到 `/var/lib/opengit`。应用在其下创建私有的 `data` 子目录。

## 原生 Git 与密钥

- 只配置 gRPC 时保留单端口部署。配置证书后 Git HTTP 监听器使用 HTTPS。仅 Git HTTP 端口支持 Git Smart HTTP。远程访问时客户端应验证主机名与 CA。
- SSH 始终使用 git 账号，以签名公钥识别真实用户。首次启用 SSH 时自动生成 `<数据目录>/ssh_host_ed25519_key`。用 `ssh-keygen -yf 主机私钥路径 | ssh-keygen -lf -` 获取指纹，通过受信渠道分发。主机私钥随数据卷持久化，不进入应用备份。另行加密保管。换机时停服恢复主机私钥，或向用户分发新的可信指纹。
- 使用 AddSshKey 登记 OpenSSH 公钥。ListSshKeys 返回 id 和 SHA-256 指纹。通过 DeleteSshKey 撤销 id。禁用账号或离线重置账号时删除其公钥。实例恢复后所有用户须重新登记。服务不接受密码登录 SSH。
- 源码根目录执行 `protoc -I proto --include_imports --include_source_info --descriptor_set_out=opengit.protoset proto/opengit.proto` 可单独生成描述符。离线包直接使用 `grpcurl -plaintext -protoset proto/opengit.protoset 127.0.0.1:50051 opengit.v1.OpenGit/Health` 检查回环实例。

## 生成离线包与容器

GitHub Actions 在 Ubuntu 24.04 的 AMD64 和 ARM64 运行器分别构建。目标主机使用 Ubuntu 24.04 或兼容的 glibc 和 zlib。服务与维护命令均内置 libgit2。AMD64 离线包使用 x86_64，ARM64 使用 aarch64。包内含服务、og、适配器、协议、文档和镜像构建文件。

使用离线包前核对 SHA256SUMS 中的文件摘要。容器使用与该包相同版本的镜像。

自行构建时，在 Linux 源码目录执行下列命令。示例使用 x86_64，镜像版本取自源码。

```sh
cargo build --locked --release --bins --target x86_64-unknown-linux-gnu
bundle=$(sh packaging/bundle.sh x86_64-unknown-linux-gnu)
tar -xzf "$bundle"
cd "$(basename "$bundle" .tar.gz)"
shasum -a 256 -c SHA256SUMS
version=$(bin/og --version | awk '{print $2}')
export OPENGIT_IMAGE="opengit:$version"
docker build -f Containerfile -t "$OPENGIT_IMAGE" .
```

默认镜像仅需 Ubuntu 24.04 基础层。构建期间无需安装软件包。断网构建用 `--build-arg RUNTIME=本地镜像名` 指定可信 Ubuntu 兼容镜像。新镜像的冒烟测试检查系统中没有 git 命令。

容器以 UID 65532 运行。使用持久卷并挂载可读的 TLS 文件。将首次启动密钥通过私有环境注入。激活后移除此变量。

```sh
docker run --rm -p 50051:50051 -p 8443:8443 -p 2222:2222 -v opengit:/var/lib/opengit \
  -e OPENGIT_GIT_HTTP_LISTEN=0.0.0.0:8443 -e OPENGIT_GIT_SSH_LISTEN=0.0.0.0:2222 \
  -v "$PWD/tls:/tls:ro" -e OPENGIT_LISTEN=0.0.0.0:50051 \
  -e OPENGIT_CERT=/tls/cert.pem -e OPENGIT_KEY=/tls/key.pem \
  -e OPENGIT_BOOTSTRAP "$OPENGIT_IMAGE"
```

## 对象存储与维护

[在线巡检、对象回收与监控](upkeep.md)说明定时任务、管理命令和故障记录。以下为停服命令。

- 每仓保留标准 SHA-1 裸仓库。不要在运行时用外部命令改写引用。
- 接收区位于裸仓库下。服务持有实例锁时清理上次中断的专用隔离目录。推送失败后检查 pending 和实际引用。不要删除待核对日志。
- `verify` 核对 HEAD、引用、对象内容、可达关系、Pack 和索引摘要。仓库使用独立对象库。拒绝外部 alternates。发现异常时保留现场，从已核验的备份恢复。
- `gc` 停服运行。先做备份并预留新包空间。保留引用、内部 MR 引用和现存引用日志所指的对象。回收不可达对象没有宽限期。新包独立读回通过后才替换旧包。

停服执行 `opengit verify`、`opengit backup` 和 `opengit gc` 前，确认维护进程仍能访问[资源文件存储](upkeep.md#资源文件存储)使用过的所有有效位置。为自定义目录保留相同的绝对路径和挂载。对 S3 核对网络、内网来源设置、私有 CA 和卷内 `object-storage.key`。即使新上传已改回实例默认位置，已有附件和 Git LFS 对象仍从原位置读取。

**回退旧版本前**，先停写。旧 Core 可能无法识别自定义目录或部分 S3 登记，切回默认位置也不会迁移旧文件。请用当前版本制作[便携备份](#在线备份)，恢复到隔离实例，确认附件和 Git LFS 对象都能在本地读取，再验证目标版本。保留原数据库、数据卷、所有资源目录、密钥和桶内对象，直至恢复验收完成。

停服 `gc` 先验证在用资源，再按登记清理自定义目录和 S3 中失去引用的文件，包括单仓恢复后已由默认位置的文件替代的副本。它不会遍历整个存储桶或自定义目录查找待删文件。删除失败时保留相应登记，修复访问或删除权限后再执行。在线回收不清理这些对象。

## 在线备份

在服务端准备专用、受限且可写的外置目录，设置 `OPENGIT_BACKUP_DIR` 为其绝对路径并重启。默认关闭。禁止把数据目录或子目录重复挂载为备份目录。容器配置见[部署指南](deploy.md)。快照是明文，使用加密存储并将副本、清单摘要和 SSH 主机私钥分开保管。

```sh
og admin backup "daily-$(date -u +%Y%m%d-%H%M%S)" --json
og admin audit --json
```

仅完整实例管理员个人令牌可调用 `CreateBackup`。名称限 1 至 80 个 ASCII 字母、数字、点、下划线或短横线，以字母或数字起始，不能含连续点或以点结尾。名称统一小写。服务端核验存储后将元数据库、Git、LFS 和附件写入临时目录，生成 `manifest.json`，同步后原子改名。已存在的目录、文件或链接均不可覆盖。返回名称、快照时间和清单的 SHA-256，成功后写入 `backup.created` 事件。客户端断开后任务仍可能完成，重试前先检查目标和审计记录。

1.18.6 在取得全局写锁后，先等待本进程已提交的 Git 引用事务清理日志，再检查未决目录。此项修复避免了 1.18.5 在发布标签等引用变更刚提交时短暂误报 `recovery required`。

- `push active` 表示仍有推送在进行。等推送结束后，核对目标目录、清单和审计，确认没有已发布的快照再重试。
- `recovery required` 表示检测到未决日志或未完成的单仓恢复。提交失败或日志清理失败都会阻止备份。保留现场，停写后核对实际引用与恢复进度，切勿手动删除日志。

1.6.1 在校验和复制全程持有写事务。1.7.0 每个实例同时只运行一个在线备份，普通查询可继续，写入按以下阶段处理。

1. 在全局写事务内固定 SQLite WAL 或 PostgreSQL 可重复读视图，并在数据卷的私有临时目录冻结仓库和默认目录中的附件。引用、配置、日志等逐文件复制，不可变 Git 对象、LFS 对象和附件优先使用硬链接。不支持硬链接时回退到复制。文件多或需要回退时，这一步仍可能让其他写入和新 Git 会话等待或超时。
2. 解除写入限制后从同一读视图取得自定义目录与 S3 的资源清单并导出元数据，释放读视图，再向外置卷复制冻结文件和清单中的资源并校验。此时的新写入不会进入本次备份。请监测 SQLite WAL 或 PostgreSQL 旧版本占用，为冻结副本和外置全量快照分别预留空间。
3. 在最终写事务内复核管理员权限，权限已撤销时放弃发布。原子改名后仍要同步父目录和提交审计事务。若此时发生错误或中断，可能已有目录却无审计记录。检查目标、清单和审计后再决定是否重试。

重启会清理数据卷 `tmp` 中服务专用的冻结目录。外置卷上中断遗留的私有暂存目录仍可能含有明文，请确认没有运行中的任务并核实内容后再处理。已发布的全量快照不会自动删除。可在备份主机配置[定时加密归档](archive.md)，独立保留去重副本和恢复回执。

在线与停服备份均将自定义目录和 S3 中的资源复制到快照的默认位置。议题、评论和发布附件写入 `blobs/`，Git LFS 对象写入对应仓库的 `lfs/objects/`。备份校验长度和 SHA-256 并写入清单。请为这些文件预留本地备份空间。文件缺失、读取失败或校验不符时不会发布快照。便携快照清除资源文件存储配置和位置登记，不携带 `object-storage.key`。

在线与停服快照共用恢复格式。整库恢复请从下节第 2 步开始。只回退单个仓库请按[单仓恢复指南](restore-repo.md)先停服预演。

## 停服备份与恢复

以下命令对 `OPENGIT_DATA` 指向的实例执行。先断开长流并停服。备份和恢复的目标目录都必须尚不存在。使用专用加密磁盘，备份本身是明文。只从受信来源恢复，单独保护清单和加密密钥。

1. 执行 `opengit verify` 检查元数据、Git、LFS 和附件。执行 `opengit backup 备份路径`。这会核对未决变更，把 PostgreSQL 或 SQLite 的已提交元数据保存到便携快照，复制裸仓库和附件并生成摘要清单。
2. 把整份备份转移到独立介质。恢复前注入新 `OPENGIT_RECOVERY_TOKEN`。把 `OPENGIT_DATA` 指向新的不存在的目录，执行 `opengit restore 备份路径`。恢复拒绝校验不通过的数据。
3. 执行 `opengit verify`。先仅绑定回环地址。使用恢复令牌通过 MintToken 生成新的个人令牌，再撤销恢复令牌。恢复将失效旧令牌、邀请和事件游标。复核离职成员与备份后的权限变动。
4. 停服后按用户分别注入不同的恢复令牌，执行 `opengit recover-user 用户名`。遗失管理员令牌时执行 `opengit recover-admin`。两者都会撤销该账号的现有令牌。通过安全渠道交付新令牌。重建 CI 令牌，并修改必需检查中的令牌 ID。接入 CodeHub 时，按原集成标识重新签发[站点凭据](auth.md#codehub-站点用户映射)，复核实例指纹、用户映射与项目授权。永久站点凭据也需重新签发。
5. 停服执行 `opengit allow-remote`，再启用远程 TLS。恢复失败时保留原实例，禁止拼接不同时间点的数据库和仓库。

整库恢复后，附件和 Git LFS 对象均从实例默认位置读取，新上传也默认写入本地。验证恢复结果时无需挂载原资源目录或连接源桶。如需继续使用自定义目录或 S3，请重新配置[资源文件存储](upkeep.md#资源文件存储)。直接复制原卷和数据库时，仍须另行保护资源目录、桶内对象和源卷密钥。

[Webhook](webhooks.md) 的卷密钥 `webhook.key` 不进入便携快照。整库恢复后所有订阅均已停用，旧密钥和投递历史已清除。核对接收端并配置新签名密钥后再启用。保留完整原卷时请单独保护卷密钥，避免快照与密钥同时泄露。

定期在独立目录演练恢复。软删除保留至少七天，过期后显式 PurgeRepository。停服执行 `opengit gc` 回收孤立仓库和附件，检查并打包有效仓库。

## Compose 升级与整库恢复回环

Compose 的基础配置同时运行 Core 和 Web。升级时保留 Core 数据卷、Web 会话卷、TLS 文件和会话密钥，先停写再运行离线维护命令。`docker compose run --rm --no-deps opengit` 复用 Core 的数据卷和密钥，但不会启动第二个服务。备份覆盖文件挂载的 `/backups` 必须位于数据卷外，目标快照不能已经存在。

```sh
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml stop
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit verify
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit backup /backups/pre-upgrade
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit migrate
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit verify
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml up -d --wait
```

恢复使用新目录，不能把快照直接恢复回原数据卷。先设置只在本次命令环境中存在的 `OPENGIT_RECOVERY_TOKEN`，执行 `restore` 和 `verify`，再启动一个仅回环监听的 Core 回读账号、仓库、附件、权限和 `schema_version`。恢复目录带有 `local-only` 标记，确认回读后才运行 `allow-remote`。Core 整库恢复会清除源实例保存的端口、证书组和 Webhook 额外允许源，首次启动沿用目标环境。单仓恢复不改变这些实例设置。

Core 便携快照不含 Web 卷。复用原卷和会话密钥时，请核对保存的导入策略和外部地址。使用新卷会同时重置会话、Web 入口和导入限制，上线前需重新配置。详见[部署配置](upkeep.md#部署配置)。

```sh
export OPENGIT_RECOVERY_TOKEN="$(openssl rand -hex 32)"
docker run --rm \
  -e OPENGIT_DATA=/var/lib/opengit/data -e OPENGIT_RECOVERY_TOKEN \
  -v /srv/opengit-recovered:/var/lib/opengit \
  -v /srv/opengit-backups/pre-upgrade:/restore:ro \
  "$OPENGIT_IMAGE" restore /restore
docker run --rm -e OPENGIT_DATA=/var/lib/opengit/data \
  -v /srv/opengit-recovered:/var/lib/opengit "$OPENGIT_IMAGE" verify
```

损坏清单、缺少 Git/LFS/附件对象、目标目录非空以及实例身份不符都必须终止恢复。保留原卷直到新目录完成 `verify` 和业务回环，恢复失败时只处理新目录，不覆盖原实例。
