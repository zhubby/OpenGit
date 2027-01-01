<!--
[INPUT]: Web 个人来源凭证、GitHub 与 GitLab 项目、自建 GitLab 的 HTTP 或 HTTPS 根地址、导入进程和目标权限。
[OUTPUT]: Web 导入来源限制、单仓预检、平台排队、心跳、预检名额与平台终态核对、Git 与 LFS 核验、可选协作历史、故障恢复、1.18.6 导入镜像权限检查和部署指南。
[POS]: 面向仓库所有者与管理员。命令行离线操作、LFS 日常使用和协议另见各自指南。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 从 GitHub 和 GitLab 导入仓库

使用 Web 的「导入仓库」将一个项目迁入本人或本人拥有的组织，目标为新建的私有仓库。导入只读取来源。预检成功后仍需确认才会建仓。要持续同步后续提交，请另行配置[镜像](mirrors.md)。

| 入口 | 来源与凭证 | 迁入内容 |
| --- | --- | --- |
| Web `/new/import` | 选择本人保存的 GitHub.com、GitLab.com、自建 GitLab 或 GitHub Enterprise Server（GHES）凭证，再从列表选择项目 | 分支、标签、Git notes、历史 LFS 对象，可选协作历史 |
| [og repo import](cli.md#批量导入导出和镜像) | 受信客户端的 HTTPS、SSH 或本机绝对路径，沿用本机 Git 认证 | Git 对象与引用。支持 `--dry-run` 和 `--state`，LFS 数据须[单独迁移](lfs.md) |
| [og repo import-history](history.md) | 本地 GitHub JSON 或通用 JSON Lines | 向已有仓库分批写入协作记录，按来源查询编号映射 |

## 准备来源凭证

实例管理员可在[部署配置](upkeep.md#部署配置)限制 Web 导入来源。按凭证绑定的实例匹配协议、主机和端口。GitHub.com 填写 `https://github.com`，带路径前缀的自建实例只填源，例如 `https://git.example.org:9443`。保存后，选仓、确认、重试、后台预检和历史分页都会检查新规则。限制不会中止已交给导入进程的 Git 或 LFS 传输，不影响取消任务或独立命令行工具。来源获准后仍须通过原有平台、凭证及网络检查。

用完整的 OpenGit 个人身份登录。受限令牌和服务令牌不能管理个人来源凭证。**在个人设置的「第三方凭证管理」中添加来源 Token**，入口为 `/account/credentials`。导入请求只引用凭证 ID。不要将 Token 写进仓库地址、凭证名称、任务参数或部署配置。

1. 在来源平台创建仅可读取该项目的 Token。需要读取 Git 仓库和所用的 LFS 对象。勾选协作历史时还要能读取相应的项目、Issue、PR 或 MR、评论及评审 API。无需授予写入权限。
2. 点击「添加凭证」，先填写凭证名称，再选择托管平台。公有平台使用固定地址。自建平台填写实例根地址，最后输入访问令牌。名称最多 64 个字符，同一账号在同一实例下不能重名，每个账号最多保存 64 条凭证。字段校验失败时可直接修正，切换平台会清空实例和令牌。
3. 保存后，列表只显示凭证名称、平台和实例地址。保存只登记凭证，实际读取权限在访问来源时检查。要修改凭证，需删除后重新添加。新凭证会使用新的 ID。删除本地记录不会撤销来源平台签发的令牌，停用时还应在来源平台撤销。

Web 导入向导使用个人保存的来源 Token 列出项目。来源 Token 与登录 OpenGit 的凭据分开管理。自建 GitLab 可直接填写 [HTTP 或 HTTPS 根地址](#自建实例配置)，无需管理员登记。建议优先使用 HTTPS。

## 预检与确认

1. 打开 `/new/import`，选择来源凭证，再从仓库列表选择项目。GitHub.com 和 GHES 使用 `所有者/仓库`，GitLab 支持嵌套群组。GitLab 来源地址由凭证保存的协议、主机、端口、路径前缀与项目路径组成。即使反向代理返回 HTTP 克隆地址，使用 HTTPS 凭证的任务仍通过 HTTPS 读取。
2. 选择目标所有者，核对自动填写的新仓库名和来源默认分支。可以修改新仓库名。组织目标要求本人是组织所有者。按需勾选「同时导入可读取的协作历史」。
3. 点击「开始预检」。导入进程抓取临时裸仓，比较来源公告和实际引用，扫描可达历史，下载并校验所需的 LFS 对象。预检会占用网络和临时空间。空来源、缺失默认分支或无法核对对象时停止。
4. 核对快照时间、默认分支、分支和标签数量、notes、对象数、预估字节、LFS 对象数与总字节。组织仓库还应核对成员默认权限，私有仓库可能已对组织成员开放。引用清单的 SHA-256 摘要按完整引用名排序，使用原始对象 ID，包括附注标签本身的 ID。
5. 在预检成功后 30 分钟内点击「确认导入」。系统创建不带初始提交的私有仓库，记录仓库 ID 和版本，补传并回读 LFS 对象，再原子推送预检时的引用，核对目标默认分支、完整引用清单和 LFS 内容。来源在预检后的新提交不会自动追加。
6. 看到 Git 核验成功后可打开仓库。选择协作历史的任务还要查看历史阶段的新增、重复、排除和核验映射统计。刷新页面后可从「近期导入任务」继续查看本人最近更新的 50 项任务，包括已完成、失败和已取消的任务。顶栏只展示进行中的任务。

### 引用与大文件范围

只包含 `refs/heads/*`、`refs/tags/*` 和 `refs/notes/*` 的可达历史。保留子模块指针，不递归访问子模块。Git LFS 批量请求使用 Basic 认证。自建 GitLab 的 HTTP 来源限同源下载，其他来源和 OpenGit 目标端要求 HTTPS。LFS 对象按 SHA-256 和长度校验，覆盖历史中已删除的文件。忽略仓库指定的替代 LFS 地址。来源返回的跨站下载仅支持允许的云端存储域名，平台 Token 不会转发给存储主机。自建 GitLab 和 GHES 须提供可直接访问的同源 LFS 下载地址。

## 协作历史与编号

Git 核验成功后，Web 后端使用 `@octokit/rest` 读取 GitHub.com 和 GHES，使用 `@gitbeaker/rest` 读取 GitLab.com 和自建 GitLab。按页采集标签、里程碑、Issue、只读历史 MR 和普通评论。采集期间来源仍可变化，报告中的页数和记录计数反映实际读取结果。

- GitHub 的 Issues 列表中标识为 PR 的占位项会跳过，使用 PR 自身的外部 ID。只导入已提交并有可识别结论的 PR 评审。GitHub.com 的来源键为 `github.com/所有者/仓库`，与[离线 GitHub 格式](history.md#github-离线-json)保持一致。再次离线导入时保留来源键的大小写。GHES 使用 `ghes/实例标识/仓库ID`，区分不同服务器上的同名仓库。
- GitLab 以实例标识和稳定项目 ID 区分来源，Issue 与 MR 分别使用 `/issues` 和 `/mrs` 后缀。同项目的 `#7` 和 `!7` 可以分别保留，普通备注按父项归属。机密 Issue、内部或机密备注、系统事件和差异行备注会被排除。不会根据当前批准状态推断历史评审。
- 保留外部作者、时间、正文和来源编号映射。不会创建同名用户、授予角色或触发提及通知。历史 MR 只供查阅，历史审批不参与本地合并。附件、行内线程、Release、CI、Webhook、分支保护和来源成员权限需另行处理。

每页请求 10 条记录，单次 API 响应最多 8 MiB。遇到 429、502 或附带 `Retry-After` 的 403 响应时，读取器按提示等待，单次等待不超过 15 秒，最多自动重试两次。等待时间更长时，任务会停止并保留已完成的进度。写入使用 `ImportHistory`，每批不超过 100 条且编码后不超过 1 MiB。每批提交后用 `ListHistoryMappings` 回读，完成整页再保存进度。重放时相同内容跳过，同一来源、类别和外部 ID 对应不同内容时停止。保留已提交的批次。

## 中断与恢复

所有账号共用由 Rust 核心持有的[平台导入队列](architecture.md#平台后台任务)。可执行任务按入队顺序调度，Rust 持久化租约、过期恢复、退避和最大尝试次数。Web 只在受控导入进程上执行第三方适配，并通过内部任务 RPC 续租和写回状态。平台执行器需要配置只用于内部 worker 的 `OPENGIT_PLATFORM_TASK_TOKEN`，该令牌必须是角色 5 的全局 service token，不能放入浏览器或用户会话。

平台另有 18 个待确认名额。新预检和需要重新预检的重试从入队起预留名额，确认、取消、失败或过期后释放。预检快照超过 30 分钟即不再占用名额，无需等待后台清理。名额用尽时可先处理已有预检。页面只轮询本人任务的进度，关闭页面不影响调度。

Web 进程启动后每秒向 Rust 请求一个 `repository.import` 任务，领取后每 15 秒检查取消并续租，平台租约为 60 秒。PostgreSQL 上这两项心跳使用[独立任务事务](concurrency.md#哪些操作可以并行)，可在 Git 发布持锁期间执行。Web 重启不会清除 Rust 队列，租约到期后由 Rust 恢复任务并按退避重新排队。Web SQLite 保存导入业务快照、会话密文和第三方凭证。若暂时没有本地执行槽，Web 会交还平台租约，不消耗重试次数。

每次预检、确认或重试都记录该次入队的平台任务 ID。后续进度更新只改变任务版本，取消时仍使用原 ID。Web 在启动时及随后每 15 秒核对排队记录与平台状态。平台重试耗尽后，页面显示失败或待核验，用户可按当前状态重试。暂时无法读取平台状态时留待下轮核对。

- **排队中**的任务自动恢复。系统按提交该次操作的原会话复核权限，后台执行不会延长会话。会话已退出、过期，或旧版排队记录缺少会话绑定时，任务会显示中断，需本人重新登录后重试。系统不会借用同账号的其他会话。
- **执行中**的任务不会自动重放。Web 本地执行租约为 45 秒，失去租约后显示失败或待核验。已开始建仓但尚未核验 Git 的任务保留待核验状态。
- **等待确认**的快照最多保留 30 分钟。后台在启动和定期核对时回收过期租约和快照，并清理超过 7 天未更新、已离开队列且无执行租约的记录。

| 看到的状态或现象 | 处理方法 |
| --- | --- |
| 无法读取来源或预检过期 | 检查项目地址、实例和 Token，有需要时替换原凭证。点击「重试」重新预检并确认新快照。修改来源、目标或凭证 ID 时新建任务。 |
| 大文件校验失败 | 检查历史指针对应的源对象、HTTPS 证书、存储出口和剩余容量。仅修复当前分支可能仍留下旧提交引用的缺失对象。 |
| 建仓结果不明 | 使用原 OpenGit 登录凭据恢复。系统用相同请求键核对建仓结果。原凭据已更换且没有可靠仓库 ID 时先人工核实，避免接管同名仓库。 |
| 待核验 | 点击「核验并继续」。按原仓库 ID 复查权限、属性、版本和引用。完全匹配则继续后续阶段，目标仍为空且授权有效才允许重推。临时快照丢失时重取来源并比较摘要和默认分支。 |
| 目标冲突 | 检查是否发生重名、改名、转移、归档、权限变化或其他推送。保留目标内容，不要清空或强推。 |
| 历史未完成 | 检查 API 读取权限、限流和来源记录。稍后重试会从已保存的分页位置继续，已核验的 Git 内容不会再次推送。 |

取消只停止未完成的工作。建仓和 Git 发布分别提交，取消或失败后可能留下空仓、已上传的 LFS 对象或已导入的记录。已登记对象仍占配额。提交与取消并发时，先核验实际结果。退出登录或会话失效可能中断任务，重新登录后查看任务状态。

## 管理员部署

使用支持仓库导入的同版核心、Web、`opengit-import` 和 `git-remote-opengit`。Web 使用远端模式和 HTTPS 入口。核心的 Health 需返回 `repository_import` 和 `import_empty_guard`，导入进程也须通过本机健康检查。核心保持无外部 Git 依赖。Web 通过受限 Unix 套接字向独立进程发送任务，进程只取得本次读取需要的来源 Token 和目标的短期授权。

从离线包构建导入镜像时，先核验包和二进制的 SHA-256。若解包环境使用 `umask 077`，在解包目录执行 `chmod 0755 bin/opengit-import bin/git-remote-opengit` 恢复发布包中的执行权限。部署前使用镜像默认用户确认两个程序都可执行。

```sh
docker run --rm --network none --entrypoint /bin/sh "$OPENGIT_IMPORT_IMAGE" -ec '
  test "$(id -u)" = 1001
  test -x /usr/local/bin/opengit-import
  test -x /usr/local/bin/git-remote-opengit
'
```

### 自建实例配置

GitHub.com 和 GitLab.com 已内置。自建实例填写根地址，可包含端口和路径前缀。地址中省略项目路径和 API 后缀。每个账号可以保存多个 GitLab 或 GHES 实例配置，同一个地址不能同时作为两种平台类型保存。路径前缀重叠时按最长的完整路径前缀匹配。公有平台和 GHES 始终要求 HTTPS。

选择「自建 GitLab」后，可直接填写 `http://gitlab.internal:8080/team` 这样的实例根地址。项目列表、预检、Git、LFS 和协作历史都使用凭证指定的协议。**HTTP 会明文传输令牌、代码、LFS 对象和协作数据，请仅在可信网络中使用。** 如需限制来源访问范围，请在 Web 和导入进程所在的网络配置出口规则。

升级前保存的凭证和任务沿用原平台。除两个公有站点外，旧版自建实例都按 GitLab 处理。如果同一地址改为 GHES，请删除旧配置并新增 GHES 配置，再创建新的导入任务。

| 类型 | 实例地址 | 私有 CA 文件 | 协作历史 API |
| --- | --- | --- | --- |
| GitHub.com | `https://github.com` | 无需配置 | `https://api.github.com` |
| GitLab.com | `https://gitlab.com` | 无需配置 | `https://gitlab.com/api/v4` |
| 自建 GitLab | 个人凭证配置中的实例地址 | `WEB_IMPORT_GITLAB_CA`（可选） | 实例地址后加 `/api/v4` |
| GHES | 个人凭证配置中的实例地址 | `WEB_IMPORT_GHES_CA`（可选） | 实例地址后加 `/api/v3` |

### Helm

在 [Web Chart 配置](../deploy/helm/opengit-web/values.yaml)中默认关闭导入。以下片段合并到已有的单副本 Web 配置中。替换镜像、服务名称和 Secret 引用，确保 gRPC 与 Git HTTPS 两个主机名均在服务证书内。

```yaml
opengit:
  grpcTarget: opengit.opengit.svc.cluster.local:50051
  tls: true
imports:
  enabled: true
  image: registry.example.org/opengit-import:1.18.6
  lfsOrigin: https://opengit.opengit.svc.cluster.local:8443
  gitlabCaSecret: gitlab-ca
  ghesCaSecret: ghes-ca
  credentialSecret: opengit-source-key
  workSize: 24Gi
```

私有 CA 可通过 `gitlabCaSecret` 或 `ghesCaSecret` 引用含 `ca.crt` 的 Secret。`credentialSecret` 提供 `credential.key`，仅 Web 使用。工作卷为临时 `emptyDir`，Pod 重建会丢失临时快照，持久任务记录用于恢复。

### Docker Compose

在[基础部署](deploy.md)上叠加 [compose.import.yaml](../deploy/compose.import.yaml)。分别配置 `OPENGIT_IMAGE`、`OPENGIT_WEB_IMAGE` 和 `OPENGIT_IMPORT_IMAGE`。指定与证书匹配、可在容器网络解析的 `OPENGIT_TLS_HOST`，配置公开 HTTPS 地址 `WEB_ORIGIN`，通过受保护的部署环境提供 `WEB_CREDENTIAL_KEY` 和角色 5 的全局服务令牌 `OPENGIT_PLATFORM_TASK_TOKEN`。基础 Compose 从 `web-session.key` 读取会话密钥，并挂载持久化会话卷。

在私有目录 `WEB_IMPORT_ROOT` 下预建 `socket` 和 `work` 两个子目录，供 UID 1001 读写。Web 和导入进程只共享套接字目录。Web 默认在宿主机 `127.0.0.1:3000` 提供服务，需要 HTTPS 反向代理。只有 Web 容器接收凭证密钥和平台任务令牌。

Compose 将可选的 GitLab 和 GHES 私有 CA 文件路径传给两个容器。使用私有 CA 时，CA 变量填写容器内路径，并为两个容器只读挂载对应文件。HTTP 不读取 CA 文件。

```yaml
services:
  web:
    volumes:
      - ./ghes-ca.crt:/etc/ghes-ca/ca.crt:ro
  importer:
    volumes:
      - ./ghes-ca.crt:/etc/ghes-ca/ca.crt:ro
```

### 存储、权限与运维

- Web 把任务和凭证分表保存在 `WEB_IMPORT_DB` 指定的 SQLite 文件，默认文件名在 `WEB_SESSION_DB` 后加 `.imports`。凭证使用 AES-256-GCM 加密，新增时绑定上游 OpenGit 实例、本人账号、来源平台和实例、凭证 ID、名称和版本。排队记录只封存加密的随机会话 ID，绑定上游实例、账号、任务 ID 和排队版本，离开队列即移除这项引用。会话引用使用从 `WEB_SESSION_KEY` 独立派生的密钥。任务表含私有项目路径与引用信息，数据库及备份都需限制访问。
- `WEB_CREDENTIAL_KEY` 应为 32 个随机字节的 Base64 编码。未提供时从 `WEB_SESSION_KEY` 派生密钥。单独保管并备份密钥，切换密钥前安排凭证重新登记。仅恢复核心数据无法恢复 Web 任务或凭证。导入进程无需登录会话库、密钥或核心数据卷。
- 两端共享 `WEB_IMPORT_SOCKET`，进程创建权限为 0600 的套接字。进程独占 `WEB_IMPORT_DIR`。目标通过 `OPENGIT_GRPC_TARGET` 和 `OPENGIT_GRPC_CA_FILE` 连接，`WEB_IMPORT_LFS_ORIGIN` 使用同一信任链下的 Git HTTPS 根地址。限制容器网络出口。导入进程需要访问来源 Git 和 LFS，迁入协作历史时还要允许 Web 访问[对应的 API](#自建实例配置)。
- 支持 SHA-1 仓库，最多 4096 条引用、100 万个可达对象、单对象 256 MiB。导入进程按新仓默认配额 10 GiB 约束临时 Git 包，LFS 清单最多 1 万个去重对象且合计不超过 10 GiB。预估 Git 字节为可达对象展开大小，实际写入还受目标配额和剩余空间限制。为并发任务和待确认快照预留空间。
- 每个 Git 命令限时 900 秒，导入进程每次任务操作限时 30 分钟。[导入授权](../proto/imports.proto)最多 900 秒，受父凭据和会话期限约束。核心重启后需要重新授权。仅核验授权可查引用和清单内 LFS 数据，禁止拉取 Git 对象包。写授权只允许指定快照的一次原子空仓发布。
- 启用后先用小型测试仓验证从预检到打开仓库的流程，再核对分支、标签、notes、历史 LFS 和所选协作记录。停用前先处理执行中的任务和待核验结果，再关闭 `imports.enabled` 或移除 Compose 导入服务与对应套接字配置。目标仓库和已写入的内容会保留。
