<!--
[INPUT]: OpenGit 镜像、TLS 文件、应用卷、可选备份卷、运行参数初值和正式环境的 PostgreSQL 凭据。
[OUTPUT]: 1.18.6 格式 36 升级回退、旧版迁移注意事项、正式包校验与镜像构建、Core 与 Web Compose、资源目录挂载、PostgreSQL 覆盖、升级恢复、默认远端集群入口、导入进程、手册构建与访问范围、Web 探针、SSE、持久卷与回读流程。
[POS]: 服务端采用单实例。备份和恢复使用运维指南。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 部署 OpenGit

默认使用已确认的 `codehub-release` 集群与 `opengit` 命名空间。日常回读和部署使用 `deploy/cluster.sh`，访问入口、NodePort 与 Tailscale 配置见[默认集群环境](cluster.md)。以下 Compose 步骤保留为通用部署参考。

## 1.18.6 升级与回退

先用 `og health --json` 查看 `schema_version`，再核对部署的镜像摘要或构建提交。部分开发版和正式版的版本号相同，升级步骤取决于实际数据格式。

| 当前格式 | 升级前要做的准备 |
| --- | --- |
| 34 及更早 | 先导出要保留的历史代码片段。格式 35 会删除片段表和对应索引。格式 34 的单仓委托另按下一行准备。PostgreSQL 大表请先演练[索引重建](database.md#升级当前实例)。 |
| 35，含 v1.18.5 正式版 | 格式 36 会删除单仓委托的映射、开户关联及相关凭据。记录仍需保留的授权关系，准备支持[站点协议](auth.md#codehub-站点用户映射)的客户端。原生账号、原生授权、仓库和审计保留。 |
| 36 | 没有新增迁移。原地更新可沿用现有用户映射、项目授权和有效的站点凭据。 |

1. 停止入口写入、导入和后台任务，记录最后确认的写入和 Git 引用。在同一停写点保存原生数据库、应用卷、Web 会话卷、配置与全部密钥。用旧程序在隔离副本验证备份可恢复，另行核对[在线备份](operations.md#在线备份)的清单和审计。
2. 保留旧卷。在副本上用新程序运行两次 `opengit migrate`，确认第二次没有新增步骤，再运行 `opengit verify`。演练成功后，在目标实例停服期间执行相同的迁移和校验。先启动 Core，再启动同版 Web 和可选的导入进程。
3. 核对版本 1.18.6、格式 36、登录、权限、Git 引用和附件。原单仓委托用户需重新接入站点、绑定用户并同步项目角色。已有站点则核对实例指纹、映射和项目权限。对缺少跳过文件记录的旧索引执行 `og search index rebuild --all --wait`，验证搜索后再开放写入。
4. 失败时保持停写，保存现场，使用旧程序与同一停写点的全部旧数据和密钥恢复。禁止旧程序打开新版卷。切换后已经接受的新写入须先保全并逐笔核对。便携整库恢复会改变实例代次，按[恢复说明](operations.md)在本地重建凭据、核实撤权，确认后再开放远端。

### 1.18.5 升级与回退

v1.14.11（`a996bdc`，格式 28）与 1.17 源码基线（`6a714a9`，格式 33）均显示 1.14.11。两者都可顺序升级到 1.18.5 的格式 35，也可用 1.18.6 直接顺序迁移到格式 36。1.17 的 PostgreSQL 便携导出遗漏 Issue 和评论附件元数据、个人资料、置顶和布局。回退时使用对应旧程序、原生数据库备份、卷和密钥，确认账号、权限、Git 与附件均可用。

### 更早版本的升级注意事项

1.15 账号安全需要升级核心到数据库格式 32，并配套更新 Web、og 和创建账号的调用方。格式 29 的账号邮箱升级会保留旧登录和占位邮箱，格式 30 至 32 追加注册策略、TOTP 及邮箱验证/密码找回动作。旧客户端不提供这些新流程，仍可使用已有 Token、SSH 和受支持的密码登录。升级前先停写并核验数据库、应用卷、Web 会话卷、`mail.key` 和 `totp.key` 的配套备份。保留原访问域名。升级后核对 `og health --json`、用户名和邮箱登录、注册策略、SMTP 回环验证、密码找回和 TOTP。回退到格式 29 或更早版本时同步恢复升级前备份，不执行降级迁移。

从格式 26 或更早版本升级时，需先核对仓库可见性。旧的 `internal=true` 仓库会变为允许匿名读取的公开仓库。升级前将需要限制访问的仓库设为私有。按核心、Web 和导入进程的顺序升级。用 `og search index status` 核对默认分支和符号索引。跨越格式 26 或索引不完整时执行 `og search index rebuild --all --wait`。详见[数据库指南](database.md)和[检索说明](discovery.md)。

兼容旧核心的 Web-only 更新可使用 `./deploy/cluster.sh --deploy-web`，只更新 Web Helm release 并保留 OpenGit StatefulSet、数据库、PVC 和运行时 Secret。完整核心与 Web 升级使用 `./deploy/cluster.sh --deploy`。Web Chart 的 `version` 表示 Chart 结构版本，`appVersion` 表示兼容的 OpenGit Web 版本。

### 启用仓库导入

1.18.6 的 Web Chart 默认关闭导入。先更新核心和 Web，确认兼容，再设置 `imports.enabled=true`、`imports.image` 和 `imports.lfsOrigin`。后者使用核心 Git HTTPS 地址，证书必须覆盖该服务名。Compose 使用附加的 `deploy/compose.import.yaml`。两种部署都要给 Web 持久存储并保管对应密钥，仅 Web 和导入进程共享套接字。具体配置和轮换风险见[仓库导入](imports.md)。

Web 就绪探针只覆盖会话和核心。上线后另用普通用户核对导入页、凭证管理、来源网络和目标回读。需要停用时先核对在途任务及目标仓库，再关闭开关，保留原有 Web 卷和密钥，避免已保存凭证无法读取。

### 核心部署

部署模板默认使用 `opengit:1.18.6`。本地构建或导入同一版本镜像。Compose 使用 `OPENGIT_IMAGE`，Helm 使用 `image.repository` 和 `image.tag`。单机快速部署默认使用 SQLite，数据库文件和应用数据共用一个目录。正式部署使用外部 PostgreSQL 加应用持久卷。两种方式都运行一个服务副本。升级或切换模式前请读[数据库指南](database.md)。

## 准备镜像

从 [v1.18.6 发布页](https://github.com/zhubby/OpenGit/releases/tag/v1.18.6) 获取对应平台的文件，使用随附的 `SHA256SUMS` 核对下载内容。Linux AMD64 和 ARM64 主机也可从 GHCR 拉取 Core 镜像，部署时核对发布说明中的镜像摘要。仓库发布流程不提供预构建的 Web 和导入镜像。

```sh
export OPENGIT_IMAGE=ghcr.io/zhubby/opengit:1.18.6
docker pull "$OPENGIT_IMAGE"
```

Helm 使用同一镜像时，设置 `image.repository=ghcr.io/zhubby/opengit` 和 `image.tag=1.18.6`。

已有同版本离线包时，解压后进入包目录，运行以下命令。Linux 主机和二进制架构需要一致。

```sh
shasum -a 256 -c SHA256SUMS
version=$(bin/og --version | awk '{print $2}')
export OPENGIT_IMAGE="opengit:$version"
docker build -t "$OPENGIT_IMAGE" -f Containerfile .
export PATH="$PWD/bin:$PATH"
```

从源码构建时，先在 Linux 上执行以下命令生成离线包。依赖见 [README](../README.md)。解压后按上方步骤构建镜像。

```sh
target="$(uname -m)-unknown-linux-gnu"
cargo build --locked --release --bins --target "$target"
bundle=$(sh packaging/bundle.sh "$target")
tar -xzf "$bundle"
cd "$(basename "$bundle" .tar.gz)"
```

基础 Compose 还需要 Web 镜像。在同版**源码根目录**构建，离线包仅附 Web 说明与标志。可选的导入镜像在**已解压的离线包根目录**使用 `docker build -f Containerfile.import -t opengit-import:1.18.6 .` 构建。无网安装前在有网机器上为目标架构构建、记录镜像 ID，使用 `docker save` 导出并校验传输摘要，目标机用 `docker load` 导入后复核。

```sh
mdbook build
python3 packaging/check-mdbook.py
docker build -f web/Dockerfile -t opengit-web:1.18.6 .
docker image inspect --format '{{.Architecture}} {{.Id}}' opengit-web:1.18.6
```

下面的命令都在包含 `deploy/` 的目录执行。两种部署各用一套独立证书和激活密钥。请在客户端安装同版本的 og。

## 正式部署的数据库

为服务准备专用空 PostgreSQL 数据库和拥有 public 模式建表权限的账号。数据库 URL 文件只含一行连接串，例如 `postgresql://opengit@db.internal:5432/opengit?sslmode=require`。实际凭证由密钥系统写入文件，密码中的保留字符要做 URL 编码。准备签发数据库服务证书的 CA，并使用证书中的主机名连接。

**Compose** 在下文 TLS 密钥目录额外提供 `database.url` 和 `database-ca.crt`，确保容器 UID 65532 可读。正式部署的每条 Compose 命令都要在基础配置后追加 `-f deploy/compose.postgres.yaml`。首次激活后只移除 init 覆盖文件。以下示例假设在部署主机上操作，证书包含 `OPENGIT_TLS_HOST`，且域名解析至管理接口。

```sh
docker compose -f deploy/compose.yaml -f deploy/compose.postgres.yaml -f deploy/compose.init.yaml up -d --wait
og auth activate alice --email alice@example.com --host "${OPENGIT_TLS_HOST:-localhost}:${OPENGIT_GRPC_PORT:-50051}" \
  --ca "${OPENGIT_SECRETS_DIR:-deploy/secrets}/ca.crt" < "${OPENGIT_SECRETS_DIR:-deploy/secrets}/bootstrap"
docker compose -f deploy/compose.yaml -f deploy/compose.postgres.yaml up -d --wait
og health --json
og auth status
```

确认 `database` 为 `postgres`，`ready` 为 `true`。应用卷中的 `data/postgres.id` 与数据库配对，卷内仍有 Git 仓库、附件、LFS 和 SSH 主机密钥。请保留整个卷。

**Helm** 在下文创建命名空间后、首次安装前，创建数据库 Secret。示例从受保护目录读取 URL 和 CA，私密内容不会写入 Helm 发布记录。

```sh
kubectl -n git create secret generic opengit-postgres \
  --from-file=database.url=/run/secrets/database.url \
  --from-file=ca.crt=/run/secrets/database-ca.crt
```

把以下配置写入 `production.yaml`。下文每次 `helm upgrade` 都带上 `-f production.yaml`。默认使用 Secret 中的 `ca.crt`。仅在自定义镜像已安装可信数据库根证书时可将 `caKey` 设为 `""`。

```yaml
database:
  mode: postgres
  existingSecret: opengit-postgres
  caKey: ca.crt
```

正式 Helm 部署在安装时同时指定 `production.yaml`，并把应用数据的 PVC 与 PostgreSQL 数据库一一对应。服务仍保持单副本，数据库连接和 CA 只从 Secret 文件读取。

```sh
helm upgrade --install opengit deploy/helm/opengit -n git --create-namespace --wait \
  -f production.yaml \
  --set tls.existingSecret=opengit-tls \
  --set bootstrap.existingSecret=opengit-bootstrap
kubectl -n git get statefulset/opengit pvc
```

## Docker Compose

基础 Compose 配置会同时启动一个 Core 和一个 Web BFF。SQLite 是默认数据库，Web 使用独立的 `web-data` 卷保存会话和事件游标。正式部署请使用上方 PostgreSQL 覆盖文件，并将 Web 放在 HTTPS 反向代理之后。仅限本机试用时，可用 OpenSSL 3 生成有效期 30 天的证书。脚本只接受不存在的密钥目录。

```sh
sh deploy/init-local.sh
docker compose -f deploy/compose.yaml -f deploy/compose.init.yaml up -d --wait
og health --json --host 127.0.0.1:50051 --ca deploy/secrets/ca.crt
og auth activate alice --email alice@example.com --host 127.0.0.1:50051 --ca deploy/secrets/ca.crt < deploy/secrets/bootstrap
```

确认 `database` 为 `sqlite`、Core 和 Web 均为 `healthy`，并检查 `http://127.0.0.1:3000/api/live` 与 `/api/ready`。本地 HTTP 示例使用 `WEB_COOKIE_SECURE=false`，仅适合回环验收。生产环境必须设置 HTTPS 的 `WEB_ORIGIN` 并保持 `WEB_COOKIE_SECURE=true`，不要通过明文 HTTP 暴露 Web。

使用基础配置重建容器，解除激活文件挂载。回收一次性密钥。此后只使用基础配置。

```sh
docker compose -f deploy/compose.yaml up -d --wait
og auth status
og repo create demo --add-readme
docker compose -f deploy/compose.yaml ps
curl --fail http://127.0.0.1:3000/api/live
curl --fail http://127.0.0.1:3000/api/ready
```

| 配置 | 默认值 | 用途 |
|---|---|---|
| OPENGIT_IMAGE | opengit:1.18.6 | 本机镜像名。使用私有仓库时先拉取镜像 |
| OPENGIT_VOLUME | data | 应用命名卷。可改为宿主机专用目录的绝对路径 |
| OPENGIT_SECRETS_DIR | ./secrets | 相对 Compose 文件解析。也可用绝对路径 |
| OPENGIT_BIND | 127.0.0.1 | 宿主机监听 IP |
| OPENGIT_TLS_HOST | localhost | 容器内健康检查使用的证书 DNS 名 |
| OPENGIT_GRPC_PORT | 50051 | gRPC 管理接口与可选 Git 适配器 |
| OPENGIT_WEB_IMAGE | opengit-web:1.18.6 | Web BFF 镜像 |
| OPENGIT_WEB_PORT | 3000 | Web BFF 端口 |
| OPENGIT_WEB_VOLUME | web-data | Web 会话和事件游标卷 |
| WEB_ORIGIN | http://localhost:3000 | Web 对外源。生产必须使用 HTTPS |
| WEB_COOKIE_SECURE | false | 本地 HTTP 验收可为 false，生产必须为 true |
| OPENGIT_HTTPS_PORT | 8443 | Git HTTPS |
| OPENGIT_SSH_PORT | 2222 | Git SSH |
| OPENGIT_BACKUP_DIR | 不挂载 | 仅配合备份覆盖文件，指定宿主机现有目录的绝对路径 |
| OPENGIT_VERIFY_INTERVAL_SECONDS | 0 | 定时巡检间隔秒数，0 关闭 |
| OPENGIT_GC_INTERVAL_SECONDS | 0 | 定时回收间隔秒数，0 关闭 |

远程部署时，使用正式域名证书。将 `OPENGIT_TLS_HOST` 设为证书包含的 DNS 名。设置 `OPENGIT_BIND` 后仅向受信网络开放端口。密钥目录含 `tls.crt` 证书链、`tls.key` 私钥、`ca.crt` 信任根和首次启动所需的 `bootstrap`、`web-session.key`。目录权限设为 0700。Compose 逐个挂载文件，需允许 Core UID 65532 和 Web UID 1001 读取各自文件。不要把密钥写入环境文件或镜像。Web 会话密钥变更会使现有 Web 会话失效，轮换后运行 `docker compose -f deploy/compose.yaml up -d --force-recreate --wait`。证书轮换只需重建 Core。

默认项目名为 opengit，命名卷为 opengit_data。保留项目名即可复用原卷。也可在首次启动前设置 `export OPENGIT_VOLUME=/srv/opengit`，预先创建该目录并授予 UID/GID 65532 独占写权限。此时 SQLite 数据库位于 `/srv/opengit/data/meta.db`，同一 `data` 目录默认保存 WAL、Git 仓库、LFS、附件和 SSH 主机密钥。升级或重建时保持挂载路径一致。

如需为附件和 Git LFS 添加独立磁盘，请提前把专用持久卷挂载到 Core 容器和停服维护容器中的同一绝对路径。再在[资源文件存储](upkeep.md#资源文件存储)中填写该容器内路径。升级时先更新 Core，再更新 Web。已启用 S3 的实例请先检查现有凭据是否覆盖发布附件和 LFS 子目录。

以下命令用于停服、迁移和校验已有 SQLite 卷。正式环境记得在每条命令中追加 PostgreSQL 覆盖文件。升级前请备份。不要使用 `down -v`，该选项会删除数据卷。

```sh
docker compose -f deploy/compose.yaml stop
docker compose -f deploy/compose.yaml run --rm --no-deps opengit migrate
docker compose -f deploy/compose.yaml run --rm --no-deps opengit verify
docker compose -f deploy/compose.yaml up -d --wait
```

### 升级与恢复

按[升级与回退](#1186-升级与回退)保留原卷和原生备份。以下示例从正在运行的 SQLite 实例读取当前 Core 镜像，先停服、校验并备份，再切换到新镜像。请提前准备供 UID 65532 独占读写的外置备份目录。启用导入的实例还需叠加 `-f deploy/compose.import.yaml` 并同步更新 `OPENGIT_IMPORT_IMAGE`。生产环境的每条命令都追加 `-f deploy/compose.postgres.yaml`，若使用外置备份目录再追加 `-f deploy/compose.backup.yaml`。

已有实例若还没有 Web 会话密钥，先在密钥目录生成一次并保留它。不要在每次升级时重新生成，否则所有 Web 会话都会失效。已有 `web-session.key` 时直接复用。

```sh
export OPENGIT_SECRETS_DIR=/srv/opengit-secrets
if [ ! -s "$OPENGIT_SECRETS_DIR/web-session.key" ]; then
  openssl rand -base64 32 | tr -d '\n' > "$OPENGIT_SECRETS_DIR/web-session.key"
  chmod 0444 "$OPENGIT_SECRETS_DIR/web-session.key"
fi
```

```sh
set -eu
export OPENGIT_BACKUP_DIR=/srv/opengit-backups
test -d "$OPENGIT_BACKUP_DIR"
core=$(docker compose -f deploy/compose.yaml ps -q opengit)
OPENGIT_IMAGE=$(docker inspect --format '{{.Config.Image}}' "$core")
export OPENGIT_IMAGE
test "$(docker image inspect --format '{{.Id}}' "$OPENGIT_IMAGE")" = "$(docker inspect --format '{{.Image}}' "$core")"
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml stop
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit verify
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit backup /backups/pre-upgrade-$(date -u +%Y%m%d-%H%M%S)
```

检查备份与恢复演练结果。确认备份可用后，切换到已在本机准备好的 1.18.6 镜像。如使用私有仓库，请替换下面的镜像名。

```sh
set -eu
export OPENGIT_IMAGE=opengit:1.18.6 OPENGIT_WEB_IMAGE=opengit-web:1.18.6
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit migrate
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit migrate
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml run --rm --no-deps opengit verify
docker compose -f deploy/compose.yaml up -d --wait
og health --json
curl --fail http://127.0.0.1:3000/api/ready
```

`backup` 需要先叠加 `compose.backup.yaml` 并设置指向已存在独立目录的 `OPENGIT_BACKUP_DIR`。备份目标和恢复目标都必须不存在。整库恢复不要覆盖原卷，先保留原卷并把快照恢复到新的 `OPENGIT_VOLUME`。恢复命令会写入 `local-only` 标记，必须完成 `verify`、回读管理员、仓库、附件和权限，再执行 `allow-remote` 并启动对外监听。

```sh
export OPENGIT_RECOVERY_TOKEN="$(openssl rand -hex 32)"
mkdir -p /srv/opengit-recovered
docker run --rm \
  -e OPENGIT_DATA=/var/lib/opengit/data \
  -e OPENGIT_RECOVERY_TOKEN \
  -v /srv/opengit-recovered:/var/lib/opengit \
  -v /srv/opengit-backups/pre-upgrade-20261231-000000:/restore:ro \
  "$OPENGIT_IMAGE" restore /restore
docker run --rm -v /srv/opengit-recovered:/var/lib/opengit \
  -e OPENGIT_DATA=/var/lib/opengit/data "$OPENGIT_IMAGE" verify
```

恢复失败时保留原卷和恢复目录，不删除或拼接不同时间点的数据库、仓库、附件和 Web 会话卷。损坏的 `manifest.json`、缺失对象、目标已存在或实例身份不匹配必须让 `restore` 失败。恢复后的 Web 会话卷应单独保留或清空，Core 恢复会使旧令牌、邀请、TOTP 和账号动作按恢复契约失效。

## Helm

使用 Helm 3 或 4、kubectl 和支持持久卷的集群。先核对当前上下文。默认镜像名为 `opengit:1.18.6`，本地集群需预加载镜像。其他集群使用受信镜像仓库，在自己的 values 文件中设置 `image.repository`、`image.tag` 和可选的 `imagePullSecrets`。每次安装或更新都要带上该文件。

### Web BFF Helm 发布

Web BFF 使用独立 Chart 和单副本 PVC。在源码根目录使用 mdBook 0.5.4 与 Python 3.9+ 构建手册，检查通过后将同一份产物打入 Web 镜像。所有已登录用户可从头像菜单的「文档」打开 `/docs`。章节、图表和搜索索引均逐请求核验登录身份。手册包含集群部署记录和内部地址，请在构建前核对内容的可见范围，并将镜像存放在受控仓库。

```sh
mdbook build
python3 packaging/check-mdbook.py
docker build -f web/Dockerfile -t registry.example.test/opengit-web:1.18.6 .
docker push registry.example.test/opengit-web:1.18.6
```

在目标命名空间创建会话密钥 Secret。OpenGit CA 可以复用服务端 TLS Secret 中的 `ca.crt`，也可以使用单独的 CA Secret。Chart 不会创建或生成任何凭据。

```sh
kubectl -n git create secret generic opengit-web-session \
  --from-file=session.key=/run/secrets/opengit-web-session.key
helm upgrade --install opengit-web deploy/helm/opengit-web -n git --create-namespace --wait \
  --set image.repository=registry.example.test/opengit-web \
  --set image.tag=1.18.6 \
  --set web.origin=https://git.example.test \
  --set web.apiOrigin=http://127.0.0.1:3000 \
  --set opengit.grpcTarget=opengit.git.svc.cluster.local:50051 \
  --set opengit.caSecret.existingSecret=opengit-tls
kubectl -n git rollout status deployment/opengit-web
kubectl -n git get deployment/opengit-web service/opengit-web pvc/opengit-web-data
```

反向代理必须转发 SSE 响应并关闭缓冲，保留长连接和 `Last-Event-ID`。生产 Web 环境必须设置 `WEB_ORIGIN`、`WEB_SESSION_KEY`、OpenGit TLS CA 和持久化 PVC。startup/liveness 使用只检查 Web 进程的 `/api/live`，readiness 使用 `/api/ready` 检查会话密钥、SQLite 完整性和写事务及 OpenGit 上游。上游不可用时 readiness 摘除流量，启动和存活检查保持成功。`opengit.compatibleVersion` 可固定兼容版本，留空时不额外限制版本。不兼容时同样返回脱敏 503。

Chart 默认不创建 Ingress。需要 NGINX Ingress 时显式打开 `ingress.enabled=true`，模板会固定 `proxy-buffering: off` 及 60 秒读取/发送超时。部署方应配置实际域名和 TLS Secret。其他 Ingress 控制器必须提供等价的 SSE 禁缓冲、heartbeat 超时和断流传播设置。

安装前可先执行只读模板检查。脚本不会生成或读取凭据，也不会写 Kubernetes 集群。

```sh
./deploy/verify-opengit-web.sh --render --output /tmp/opengit-web.yaml
helm lint deploy/helm/opengit-web --set web.origin=https://git.example.test
```

在已准备 Secret、values 和集群上下文后，live/install 都要求明确提供 `--context` 和 `--values`，Helm 与 kubectl 使用同一上下文。`--live` 只回读单副本、Service、挂载 PVC、Pod 和探针。`--install` 会执行 `helm upgrade --install`，仅在目标上下文已经核对且获得部署授权后运行。

```sh
./deploy/verify-opengit-web.sh --live --context isolated-opengit --namespace git --release opengit-web --values production.yaml
# 明确授权后才执行
./deploy/verify-opengit-web.sh --install --context isolated-opengit --namespace git --release opengit-web --values production.yaml
```

Chart 固定单副本。默认申请 1 GiB 的 ReadWriteOnce 卷，按仓库、会话和活动规模调整 `persistence.size`。选择支持本地文件锁、硬链接和原子改名的块存储或本地盘。禁止 NFS 和多写共享卷。卷必须可由 UID/GID 1001 写入。StorageClass 不支持 fsGroup 时，先由存储管理员配置权限。

本地验证可生成仅用于端口转发的证书。生产环境请替换成实际访问域名的证书和单独生成的高熵激活文件。激活密钥建议用 `openssl rand -hex 32` 生成。Secret 由部署方提供，Helm 只存储名称。

```sh
kubectl config current-context
kubectl create namespace git
secrets="$(mktemp -d)/opengit"
sh deploy/init-local.sh "$secrets"
kubectl -n git create secret tls opengit-tls --cert="$secrets/tls.crt" --key="$secrets/tls.key"
kubectl -n git create secret generic opengit-bootstrap --from-file="$secrets/bootstrap"
helm upgrade --install opengit deploy/helm/opengit -n git --wait \
  --set bootstrap.existingSecret=opengit-bootstrap
kubectl -n git get pods,svc,pvc
```

默认 Service 为 ClusterIP。在另一个终端启动端口转发，保留原终端中的 `secrets` 变量。

```sh
kubectl -n git port-forward service/opengit 50051:50051 8443:8443 2222:2222
```

在原终端激活并移除一次性 Secret。Pod 替换后重新启动端口转发，运行 `og auth status` 检查账号。

```sh
og auth activate alice --email alice@example.com --host 127.0.0.1:50051 --ca "$secrets/ca.crt" < "$secrets/bootstrap"
helm upgrade opengit deploy/helm/opengit -n git --wait --set-string bootstrap.existingSecret=""
kubectl -n git rollout status statefulset/opengit
kubectl -n git delete secret opengit-bootstrap
```

- [values.yaml](../deploy/helm/opengit/values.yaml) 可设置 `tls.existingSecret`、`persistence.storageClass`、`persistence.size`、`resources` 和 `nodeSelector`。使用已有卷时，在安装时指定 `persistence.existingClaim`。
- 外部访问可设置 `service.type=LoadBalancer` 或 `NodePort`。三个端口均使用 TCP。gRPC 与 Git HTTPS 在服务端终止 TLS。配置对应防火墙策略。
- OpenGit 的 Prometheus 端点位于独立的内部指标 Service 的 `/metrics`。安装 Prometheus Operator 的集群设置 `metrics.enabled=true` 和顶层 `serviceMonitor.enabled=true`，并按证书的 SAN 配置 `serviceMonitor.tlsConfig`。当前版本不再读取旧的 `metrics.serviceMonitor` 嵌套配置。该端点只输出不含仓库和账号标签的聚合值，不会增加 Git NodePort 的路径。
- 启动、就绪与存活探针检查 gRPC TCP 端口。另用 `og health` 验证 TLS、证书域名和 RPC。替换 TLS Secret 后执行 `kubectl -n git rollout restart statefulset/opengit`。
- 卸载保留 StatefulSet 创建的 PVC。重新安装时使用相同命名空间和发布名，或显式指定原 PVC。删除命名空间会删除其中的 PVC。请按[运维说明](operations.md)执行停服备份，另行保管 SSH 主机密钥。

## 可选的在线备份与定时维护

两种部署默认都不挂载备份目录，也不定时巡检或回收。三个功能可以分别开启。定时维护周期可在 [Admin 系统配置](upkeep.md#系统配置与限流)在线修改。以下 Compose 和 Helm 示例中的周期只用于尚未保存运行参数的实例，修改部署值不会覆盖管理员已保存的计划。备份卷应与应用卷独立，支持文件同步和原子改名，允许 UID/GID 65532 独占读写。禁止将应用数据目录或它的子目录再次挂载为备份卷。备份包含私有代码和账号数据，应加密保存并定期验证恢复。

**Compose** 在宿主机准备现有目录。启用备份后，后续 Compose 命令都在原有配置上追加 `-f deploy/compose.backup.yaml`。容器内路径固定为 `/backups`。以下示例沿用 SQLite，正式部署保留 PostgreSQL 覆盖文件。

```sh
export OPENGIT_BACKUP_DIR=/srv/opengit-backups
export OPENGIT_VERIFY_INTERVAL_SECONDS=86400
export OPENGIT_GC_INTERVAL_SECONDS=604800
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml config --quiet
docker compose -f deploy/compose.yaml -f deploy/compose.backup.yaml up -d --wait
```

**Helm** 在发布所在命名空间准备独立的现有 PVC。将下面的配置合并到部署使用的 values 文件，再按原命令更新。Chart 仅挂载备份 PVC 到 `/backups`，不会创建它。备份 PVC 与应用 PVC 同名时模板会拒绝渲染。

```yaml
backup:
  existingClaim: opengit-backups
maintenance:
  verifyIntervalSeconds: 86400
  gcIntervalSeconds: 604800
```

两个间隔均接受 0 至 31536000 的整数秒数。示例每天巡检一次，每周回收一次。启用 GC 前确认已有可恢复的快照，未被引用或引用日志保留的对象可能被删除。定时维护不会自动创建备份。

使用完整权限的实例管理员个人令牌确认间隔，再手动创建唯一名称的快照。备份期间写入可能等待或超时，请安排在低峰。在备份卷中核对返回的 `manifest_sha256` 和对应的 `manifest.json`。单仓替换仍需停服，操作见[单仓恢复](restore-repo.md)、[巡检与回收](upkeep.md)和[运维说明](operations.md)。

```sh
og admin monitor --json
og admin backup "snapshot-$(date -u +%Y%m%d-%H%M%S)" --json
```
