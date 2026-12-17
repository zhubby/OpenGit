<!--
[INPUT]: 当前源码构建的 OpenGit 镜像、TLS 文件、空卷和部署模板。
[OUTPUT]: Compose 与 Helm 的首次启动、激活、重启和卷复用流程。
[POS]: 服务端采用单实例。备份和恢复使用运维指南。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 部署 OpenGit

开发版使用 `opengit:1.2.0-dev`。本地构建或导入同一版本镜像。服务只接受新的空数据目录或当前格式的实例。不要挂载其他格式的数据库。首次启动后，数据卷同时保存 SQLite、Git 裸仓库、附件和 SSH 主机密钥。

## 准备镜像

已有同版本离线包时，解压后进入包目录，运行以下命令。Linux 主机和二进制架构需要一致。

```sh
shasum -a 256 -c SHA256SUMS
docker build -t opengit:1.2.0-dev -f Containerfile .
export PATH="$PWD/bin:$PATH"
```

从源码构建时，先在 Linux 上执行以下命令生成离线包。依赖见 [README](../README.md)。解压后按上方步骤构建镜像。

```sh
target="$(uname -m)-unknown-linux-gnu"
cargo build --locked --workspace --release --bins --target "$target"
sh packaging/bundle.sh "$target"
tar -xzf "target/opengit-1.2.0-dev-$target.tar.gz"
cd "opengit-1.2.0-dev-$target"
```

下面的命令都在包含 `deploy/` 的目录执行。两种部署各用一套独立证书和激活密钥。请在客户端安装同版本的 og。

## Docker Compose

先准备 TLS 和首次激活文件。仅限本机试用时，可用 OpenSSL 3 生成有效期 30 天的证书。脚本只接受不存在的目标目录。

```sh
sh deploy/init-local.sh
docker compose -f deploy/compose.yaml -f deploy/compose.init.yaml up -d --wait
og health --host 127.0.0.1:50051 --ca deploy/secrets/ca.crt
og auth activate alice --host 127.0.0.1:50051 --ca deploy/secrets/ca.crt < deploy/secrets/bootstrap
```

确认激活成功。使用基础配置重建容器，解除激活文件挂载。回收一次性密钥。此后只使用基础配置。

```sh
docker compose -f deploy/compose.yaml up -d --wait
og auth status
og repo create demo --add-readme
docker compose -f deploy/compose.yaml ps
```

| 配置 | 默认值 | 用途 |
|---|---|---|
| OPENGIT_IMAGE | opengit:1.2.0-dev | 本机镜像名。使用私有仓库时先拉取镜像 |
| OPENGIT_SECRETS_DIR | ./secrets | 相对 Compose 文件解析。也可用绝对路径 |
| OPENGIT_BIND | 127.0.0.1 | 宿主机监听 IP |
| OPENGIT_TLS_HOST | localhost | 容器内健康检查使用的证书 DNS 名 |
| OPENGIT_GRPC_PORT | 50051 | gRPC 管理接口与可选 Git 适配器 |
| OPENGIT_HTTPS_PORT | 8443 | Git HTTPS |
| OPENGIT_SSH_PORT | 2222 | Git SSH |

远程部署时，使用正式域名证书。将 `OPENGIT_TLS_HOST` 设为证书包含的 DNS 名。设置 `OPENGIT_BIND` 后仅向受信网络开放端口。密钥目录含 `tls.crt` 证书链、`tls.key` 私钥、`ca.crt` 信任根和首次启动所需的 `bootstrap`。目录权限设为 0700。Compose 逐个挂载文件，需允许容器 UID 65532 读取。不要把密钥写入环境文件或镜像。证书轮换后运行 `docker compose -f deploy/compose.yaml up -d --force-recreate --wait`。

默认项目名为 opengit，命名卷为 opengit_data。保留项目名即可复用原卷。停服和校验使用以下命令。不要使用 `down -v`，该选项会删除数据卷。

```sh
docker compose -f deploy/compose.yaml stop
docker compose -f deploy/compose.yaml run --rm --no-deps opengit verify
docker compose -f deploy/compose.yaml up -d --wait
```

## Helm

使用 Helm 3 或 4、kubectl 和支持持久卷的集群。先核对当前上下文。默认镜像名为 `opengit:1.2.0-dev`，本地集群需预加载镜像。其他集群使用受信镜像仓库，在自己的 values 文件中设置 `image.repository`、`image.tag` 和可选的 `imagePullSecrets`。每次安装或更新都要带上该文件。

Chart 固定单副本。默认申请 20 GiB 的 ReadWriteOnce 卷。选择支持本地文件锁、硬链接和原子改名的块存储或本地盘。禁止 NFS 和多写共享卷。卷必须可由 UID/GID 65532 写入。StorageClass 不支持 fsGroup 时，先由存储管理员配置权限。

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
og auth activate alice --host 127.0.0.1:50051 --ca "$secrets/ca.crt" < "$secrets/bootstrap"
helm upgrade opengit deploy/helm/opengit -n git --wait --set-string bootstrap.existingSecret=""
kubectl -n git rollout status statefulset/opengit
kubectl -n git delete secret opengit-bootstrap
```

- [values.yaml](../deploy/helm/opengit/values.yaml) 可设置 `tls.existingSecret`、`persistence.storageClass`、`persistence.size`、`resources` 和 `nodeSelector`。使用已有卷时，在安装时指定 `persistence.existingClaim`。
- 外部访问可设置 `service.type=LoadBalancer` 或 `NodePort`。三个端口均使用 TCP。gRPC 与 Git HTTPS 在服务端终止 TLS。配置对应防火墙策略。
- 启动、就绪与存活探针检查 gRPC TCP 端口。另用 `og health` 验证 TLS、证书域名和 RPC。替换 TLS Secret 后执行 `kubectl -n git rollout restart statefulset/opengit`。
- 卸载保留 StatefulSet 创建的 PVC。重新安装时使用相同命名空间和发布名，或显式指定原 PVC。删除命名空间会删除其中的 PVC。请按[运维说明](operations.md)执行停服备份，另行保管 SSH 主机密钥。
