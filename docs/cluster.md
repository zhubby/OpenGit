<!--
[INPUT]: 用户确认的集群、既有 PostgreSQL 与应用卷、NodePort、本机代理和 Tailscale。
[OUTPUT]: GitLab 导入验收入口、个人主页贡献图上线、附件对象存储上线、仓库管理与账号邮箱上线、Web 国际化修复上线、Wiki 与讨论区上线、部署配置上线、访问令牌与系统设置上线、管理功能与文档入口上线、系统配置与限流上线、1.18.6 同格式生产升级与验收、永久站点凭据轮换、站点托管与格式 36 生产迁移、1.18.5 生产迁移与验收、默认部署与导入入口、1.14.5 仓库代码统计发布与线上验收、1.14.3 全版本发布与线上验收、1.14.2 Web 代码三列布局验收、1.14.1 Git LFS 网页下载与用量验收、1.13.0 个人主页与登录保持验收、1.12.1 同格式升级与导入镜像修复、格式 21/22 停写备份和恢复演练、搜索格式 24 至 26 隔离升级与撤权演练、个人设置、组织设置、提交历史与差异、管理员手册与动效、仓库概览与全局搜索、仓库设置与导入、真实协作与权限、账号密码、双语字体、通知铃铛和 Admin 升级、验收与清理边界。
[POS]: codehub-release 的现有 OpenGit 环境，保留数据和凭据，替代本机测试实例。
[PROTOCOL]: Update this header, then check AGENTS.md
-->

# 默认集群环境

后续部署使用集群 `18bb87c4-2b3b-40de-a3b7-e5177e823eed`。用户已确认其 API 地址为 `https://10.169.1.237:6443`，本机 context 为 `codehub-release`，命名空间为 `opengit`。部署脚本始终显式传递 context，不改变 kubeconfig 的当前上下文。最近的升级与性能记录见 [GitLab 导入与文件预览修复](cluster-gitlab.md)。

## 个人主页贡献图上线

2027-01-02 02:07:59 UTC 开始切换，02:08:39 通过就绪检查。[Web](../deploy/cluster-web.yaml) 从 Helm 修订 114 升至 115，使用主线 `8dbdb30`，包含 26 周贡献图和对象存储设置弹窗。仅 Web 镜像变更，Core 修订 73、数据库修订 1、格式 36 和导入镜像保持不变。上线前已备份 Helm 配置、会话库和导入库，两份 SQLite 副本的完整性和外键检查通过。回退前核对当前修订和在途导入任务，再恢复 Web 修订 114，保留数据卷。

正式入口逐格核对了 182 个 UTC 时段和提交次数，验证了桌面悬浮、键盘操作和 390、320 像素视口的轻触提示。验收账号的提交次数均为零。相同镜像在本地用样例数据验证了八档绿色、独立零值和非零提示，中英文共 6 项检查通过。验收会话已退出，临时令牌已撤销。

## 附件对象存储上线

2027-01-01 17:01:13 UTC 开始切换，17:03:03 两个应用就绪。主线 `def2a48` 构建的 [Core](../deploy/cluster-opengit.yaml) 和 [Web](../deploy/cluster-web.yaml) 分别从 Helm 修订 72、113 升至 73、114。导入进程沿用 `a46819b`。数据库修订 1，格式 36，生产未执行迁移。

上线前分项备份 PostgreSQL、应用卷、Web 会话卷、配置和密钥。32 项摘要、两份 SQLite 完整性和外键检查及隔离恢复演练通过。17:03:41 完成正式入口 27 项 Chromium 检查和临时令牌撤销。1440 和 320 像素下核对了[对象存储](upkeep.md#对象存储)页面及未保存的草稿。生产继续使用本地附件，未配置凭据或访问外部桶。试连和启停在隔离的 SQLite 和 PostgreSQL 实例上验证。

回退前先停写，核对修订、在途任务和远端附件登记。若仍为本地存储且无远端登记，可依次恢复 Web 修订 113 和 Core 修订 72。已有远端附件时先按[回退指南](operations.md#对象存储与维护)处理，切回本地不会迁移旧附件。

## 仓库管理与账号邮箱上线

2027-01-01 16:40:41 UTC 开始切换，16:42:29 两个应用就绪。主线 `1992be9` 构建的 [Core](../deploy/cluster-opengit.yaml) 和 [Web](../deploy/cluster-web.yaml) 分别从 Helm 修订 71、112 升至 72、113。导入进程沿用 `a46819b`，数据库修订 1，格式 36。生产未执行迁移。

- 上线前在线分项备份 PostgreSQL、应用卷、Web 会话卷、配置和密钥，32 项摘要和两份 SQLite 完整性及外键检查通过。各项备份时间不同。隔离恢复后，旧版校验、新版两次迁移和校验均通过。目标节点比对了 4 个程序、Web 构建标识和 88 个手册文件，10 个 Helm 资源只更新两个镜像。
- 16:44:20 完成正式入口 22 项 Chromium 检查和临时令牌撤销。1440 和 320 像素下核对了[仓库管理](auth.md#仓库管理)筛选、新增与编辑弹窗、用户列表邮箱、SMTP 和改密弹窗，未提交业务变更或向外发信。实际读写在隔离的 SQLite 和 PostgreSQL 实例各通过 33 项测试。

如需回退，先核对修订与在途任务，依次恢复 Web 修订 112 和 Core 修订 71，保留数据库和数据卷。

## Web 国际化修复上线

2027-01-01 13:40:17 UTC 开始切换，13:40:57 [Web](../deploy/cluster-web.yaml) 从修订 111 升至 112 并通过就绪检查。镜像由主线提交 `eade655` 构建，摘要为 `sha256:08a191cd43e02d758238730d29aa832d00e360f5f94dbd63b464c5b3aa07ee8a`。运行中的构建标识和 138 个手册、词典与协议文件的摘要均与本地镜像一致。导入镜像、Core 修订 71 和数据库修订 1 保持不变，未执行迁移。

13:43:48 完成正式入口验收。Chromium 在中英文、1440 和 320 像素下核对了账号找回和验证页、项目创建表单、仓库安全设置、Wiki 与讨论区检索、Markdown 脚注和发帖表单。账号失败响应由浏览器模拟。未发送邮件或保存表单，验收会话已退出，临时令牌已撤销。上线前已备份 Web 会话库、导入库与 Helm 配置。回退前核对当前修订和在途导入任务，再恢复 Web 修订 111，保留数据卷和格式 36。

## Wiki 与讨论区上线

2027-01-01 09:40:21 UTC 开始部署双语 Wiki 和讨论区，[Web](../deploy/cluster-web.yaml) 从修订 109 升至 110。验收发现慢查询时会提前显示「清除筛选」，在 `1653c2d` 上修复后以源码快照 `67b05a912904` 构建镜像（`sha256:975d4212c3c7fdda0036167b05c3bde1192c330227ec862d4644fc26b5d23c21`）。修订 111 于 09:51:34 就绪，Core 和数据库仍为修订 71 和 1，导入镜像不变，未执行迁移。

09:52:19 完成正式入口的 78 项 Chromium 检查，覆盖中文桌面和英文 320 像素窄屏下的延迟检索、清除筛选、Markdown 预览、发帖表单与退出。未写入仓库内容，临时令牌已撤销。读写流程在隔离的 SQLite 和 PostgreSQL 实例验证。上线前已备份 Web 会话库、导入库和 Helm 配置。如需回退，先核对导入任务和当前修订，再恢复 Web 修订 109，保留数据卷与数据库格式 36。

## 部署配置上线

2027-01-01 08:08:48 UTC 开始切换，08:10:36 两个应用均已就绪，08:13:02 完成正式入口验收和临时令牌清理。[Core](../deploy/cluster-opengit.yaml) 和 [Web](../deploy/cluster-web.yaml) 的 Helm 修订分别从 70、108 升至 71、109。两个内部镜像均由本地隔离快照构建，基于 `a1bbf91` 加入[部署配置](upkeep.md#部署配置)改动，源码清单的 SHA-256 前缀为 `ee10a0fde63d`。版本仍为 1.18.6，导入进程沿用 `a46819b`，数据库修订保持 1。

- 在线分项备份 PostgreSQL、应用卷、Web 会话卷、配置与密钥，32 项摘要及两份 SQLite 完整性和外键检查通过。各项备份时间不同。在隔离容器中恢复 PostgreSQL 和应用卷，用旧版校验，再用新版迁移两次并校验。数据格式保持 36，生产未执行迁移。
- 目标节点核对了 4 个程序、Web 构建标识和 88 个手册文件。Helm 的 10 个资源仅变更两个镜像。集群和正式域名探针、导入套接字、私仓 Git HTTPS 克隆与对象连通性检查通过。数据库 Pod、3 个 PVC、6 个 Service、7 个运行时 Secret、网络策略、站点映射和永久站点凭据保持不变。
- 正式入口通过 39 项 Chromium 检查，覆盖四组草稿、生效提示、7 项只读状态、320 像素窄屏、手册、退出和匿名访问限制。现网使用默认 TLS 证书，尚未挂载可选证书组。未保存生产设置，保存和重启生效在隔离实例验证。两轮验收的会话均已退出，临时令牌均已撤销。

如需回退，先核对修订、任务及已保存的配置，再依次恢复 Web 修订 108 和 Core 修订 70，保留数据库与数据卷。

## 访问令牌与系统设置上线

2027-01-01 07:07:34 UTC 开始切换，07:09:23 两个应用均已就绪，07:11:35 完成正式入口验收和临时令牌清理。[Web](../deploy/cluster-web.yaml) 使用主线 `367e1ca`，Helm 修订由 107 升至 108。[Core](../deploy/cluster-opengit.yaml) 复用 `5d78937` 的 Linux AMD64 构建，修订由 69 升至 70。两次提交的 Core 源码和协议一致。版本仍为 1.18.6，导入进程沿用 `a46819b`，数据库修订保持 1。

- 上线前在线分项备份 PostgreSQL、应用卷、Web 会话卷、配置与密钥。32 项摘要和两份 SQLite 完整性、外键检查通过。分项备份不保证同一停写点。隔离恢复后用旧版校验，再用新版执行两次迁移和一次校验，均保持格式 36。生产未执行迁移。
- 节点预拉核对了 4 个程序、Web 构建标识和 82 个手册文件。Helm 的 10 个资源仅变更 Core 和 Web 镜像。集群探针、正式域名就绪检查、导入套接字和私仓 Git HTTPS 克隆通过。数据库 Pod、3 个 PVC、6 个 Service、7 个运行时 Secret、网络策略、站点映射和永久站点凭据保持不变。
- 正式入口通过 33 项 Chromium 检查，覆盖[访问令牌](auth.md#个人访问令牌)列表、默认 30 天、窄屏自定义时长、取消撤销、匿名访问限制、注册方式下拉菜单和[系统配置](upkeep.md#系统配置与限流)中的系统邮箱。未修改生产设置。验收会话已退出，临时令牌已撤销并核对清除。弹窗实际创建、复制、独立登录及撤销失效在隔离 TLS 实例验证。

如需回退，先核对当前修订和任务状态，再依次恢复 Web 修订 107 和 Core 修订 69，保留数据库和数据卷。

## 管理功能与文档入口上线

2027-01-01 05:56:32 UTC 开始切换，05:58:19 两个应用均已就绪，05:59:01 完成正式入口验收和临时令牌清理。[Core](../deploy/cluster-opengit.yaml) 和 [Web](../deploy/cluster-web.yaml) 从主线 `29a7b39` 升至 `399e9b3`，Helm 修订号分别由 68、106 升至 69、107。版本标识仍为 1.18.6，独立导入进程沿用 `a46819b`，数据库修订号保持 1。本次也包含[站点工号与邮箱匹配](auth.md#codehub-站点用户映射)，接入方应通过 `employee_id_matching` 确认支持工号匹配。

- 切换前在线分项备份 PostgreSQL、应用卷、Web 会话卷、配置和密钥，核对 32 项摘要及两份 SQLite 的完整性和外键。分项备份不保证同一停写点。在隔离容器恢复数据库和应用卷后，用旧镜像校验，再用新镜像连续执行两次迁移和一次校验。数据格式保持 36，生产未执行迁移。
- 节点预拉后核对 Core 的 4 个程序、Web 构建标识和 82 个手册文件。两套 Chart 的 10 个资源仅变更 Core 和 Web 镜像，Helm 实际清单与预演一致。全部容器就绪且零重启。数据库 Pod、3 个 PVC、6 个 Service、7 个运行时 Secret、网络策略、站点映射、项目成员与永久站点凭据均保持不变。
- 正式入口通过 29 项 Chromium 检查。逐项核对[系统配置](upkeep.md#系统配置与限流)的 16 个运行参数，文件传输并发为 64，总传输并发为 96。仓库实时状态为 `LIVE`。核对组织、项目、用户列表和运维状态，打开并取消管理弹窗，检查测试邮件表单，从头像菜单进入手册并完成中文搜索。匿名访问受限，未出现页面错误或意外写入。未更改生产设置、执行维护或发送邮件。
- 集群检查、正式域名就绪检查、导入套接字健康请求均通过。私仓 Git HTTPS 克隆的 HEAD 与远端一致，`git fsck --connectivity-only` 通过。退出后撤销了验收令牌并确认其不在列表中。

如需回退，先核对当前修订和任务状态，再依次恢复 Web 修订 106 和 Core 修订 68，保留数据库和数据卷。回退后接入方须重新检查工号匹配能力。

## 系统配置与限流上线

2027-01-01 04:49:42 UTC 开始切换，04:51:30 两个应用均已就绪，04:52:13 完成正式入口验收和临时令牌清理。[Core](../deploy/cluster-opengit.yaml) 和 [Web](../deploy/cluster-web.yaml) 使用主线提交 `29a7b39`，Helm 修订号分别由 67、105 升至 68、106。版本标识仍为 1.18.6。独立导入进程沿用 `a46819b`，数据库修订号保持 1。

- 切换前完成 PostgreSQL、应用卷、Web 会话卷、配置和密钥的在线分项备份。32 项摘要和两份 SQLite 的完整性、外键检查通过。隔离恢复后用旧版和新版 Core 校验，格式均为 36。分项备份不保证同一停写点。生产未执行迁移。
- 节点预拉后核对 Core 的 4 个程序、Web 构建标识与 82 个手册文件。两套 Chart 的 10 个资源只变更 Core 和 Web 镜像及 Grafana 的三处说明文字。切换时单副本就绪探针短暂失败，切换后所有容器就绪、零重启，镜像摘要与清单一致。数据库 Pod、3 个 PVC、6 个 Service、7 个运行时 Secret、网络策略、站点映射和永久站点凭据保持不变。
- 正式入口通过 24 项 Chromium 检查。管理员从健康页进入[系统配置](upkeep.md#系统配置与限流)，逐项核对 16 个运行参数与接口返回值，并打开注册策略、系统邮箱和部署配置。文件传输并发为 64，传输总并发为 96，Core 事件订阅和 Web 上游订阅各为 64，浏览器连接为 256，普通请求限额为每分钟 6000 次。仓库实时事件显示 `LIVE`，匿名访问受限。验收未更改生产设置，未压测或注入故障。
- 集群检查、Tailscale 就绪检查、导入套接字健康请求和私仓 Git HTTPS 克隆通过。克隆的 HEAD 与远端一致，`git fsck --connectivity-only` 通过。退出会话后已撤销临时令牌并确认其不在列表中。

当时的同格式回退顺序为先恢复 Web 修订 105，再恢复 Core 修订 67，保留数据库和数据卷。回退前先核对当前修订和任务状态。

## 1.18.6 生产升级与验收

2027-01-01 02:45:41 UTC 开始切换，02:47:31 正式域名就绪检查通过，02:48:29 完成验收和临时凭据清理。生产使用 [v1.18.6](validation.md#2027-01-01--1186-正式放行) 的提交 `a46819b`。[Core](../deploy/cluster-opengit.yaml) 的 Helm 修订号从 66 升至 67，[Web 和导入进程](../deploy/cluster-web.yaml) 从 104 升至 105，数据库保持 1。

- 升级前对 PostgreSQL、应用卷、Web 会话卷、配置和密钥做在线分项备份。32 项 SHA-256 校验及两份 SQLite 的完整性和外键检查通过。在隔离容器中恢复数据库和应用卷，先用原生产镜像校验，再用新镜像连续执行两次迁移和一次校验。格式保持 36，永久站点凭据仍为 `expires=0`。分项备份不保证同一停写点，跨格式回退仍须使用[配套备份](database.md#升级当前实例)。
- 生产已运行格式 36，未重跑迁移或重建索引。节点预拉取后核对 Core 的 4 个程序、Web 构建标识与 82 个手册文件、导入镜像的 2 个程序。两套 Chart 的 10 个资源仅改变三个镜像和 Web 兼容版本。数据库 Pod、3 个 PVC、6 个 Service、7 个运行时 Secret 和网络策略保持不变。站点、账号映射、项目成员及永久站点凭据的摘要与升级前一致。
- 运行镜像摘要与部署参数一致，所有容器就绪且零重启。集群检查、导入进程套接字健康请求和 Tailscale 正式入口均通过。gRPC 返回 `ready=true`、`version=1.18.6`、`database=postgres`、`schema_version=36`。16 个有修订的在用仓库索引均为 `ready`。31 条 `missing` 中，27 条属于软删除仓库，4 条没有默认分支修订。
- 正式域名下的 20 项 Chromium 检查通过，覆盖匿名访问限制、临时令牌登录、安全会话、仓库目录和代码、实时事件、管理员健康页、手册中文搜索、升级和两项修复说明、退出与再次拒绝匿名访问。无意外写入或页面错误。私仓 Git HTTPS 的 `ls-remote` 与单分支克隆 HEAD 相符，`git fsck --connectivity-only` 通过。验收后按 ID 撤销临时令牌，确认令牌已不在列表中。

此次 1.18.6 正式版升级的同格式回退使用切换前的 Core 修订 66（`33fe884`）和 Web 修订 104。禁止用格式 35 的 v1.18.5 正式版 Core 打开当前数据卷。

## 永久站点凭据轮换

2027-01-01 00:38 至 00:39 UTC，Core 升级到提交 `33fe884`，部署参数见 `71382b6`。Helm 修订号为 66，预演与实际清单均仅变更 Core 镜像。生产节点预拉时校验了服务端和 og 两个程序的摘要。数据库保持格式 36，Web、导入进程和数据库 Pod 未变，三个 PVC 保持原绑定。`./deploy/cluster.sh --check` 与 gRPC 就绪检查通过。

在同一集成标识下签发[永久站点凭据](auth.md#codehub-站点用户映射)，经 CodeHub 预检后更新原站点，确认新凭据生效再撤销旧凭据。撤销后再次通过连接测试。OpenGit 只保留一张对应的站点管理凭据，`expires = 0`。站点白名单为空，未同步项目或新增用户映射。映射用户凭据仍最多有效 60 秒。

## 站点托管与格式 36 生产迁移

2026-12-31 19:27:32 至 19:30:44 UTC，Core 从 1.18.5 正式版升级至主线提交 `cdbd659`，PostgreSQL 中的 OpenGit 数据格式从 35 升至 36。Core 仍报告版本 `1.18.5`，核对时应同时检查格式和[镜像摘要](../deploy/cluster-opengit.yaml)。Core Helm 修订号为 65，Web 和导入进程保持 104，数据库保持 1。

1. 在线备份和演练通过后，依次停 Web、导入进程和 Core。确认旧 Pod 已退出，关闭其残留的无事务空闲连接，核对无其他客户端和在途任务后，对数据库、应用卷、会话卷和运行配置做同一停写点的配套备份。31 项 SHA-256 校验及两份会话数据库的完整性和外键检查通过。备份保存在仓库外的私有目录。
2. 在断网容器内恢复 PostgreSQL 和应用卷。原生产镜像验证格式 35 通过，新镜像连续执行两次迁移和一次完整性校验后得到格式 36。随后用同一新镜像在生产执行两次 `opengit migrate` 和一次 `opengit verify`。核对 16 张业务表的行数和内容摘要、末尾事件 ID 和 707 个受保护文件均与停写点一致。旧委托相关表已删除，回退需恢复[配套备份](database.md#升级当前实例)。
3. 清理迁移任务后恢复服务。数据库 Pod、三个 PVC、六个 Service 和七个运行时 Secret 保持不变。运行镜像摘要与部署参数一致，所有容器就绪且零重启。`./deploy/cluster.sh --check` 通过，正式域名的 gRPC 返回 `ready=true`、`database=postgres`、`schema_version=36`。未附令牌时，`GetSiteIntegration` 和 `ListSiteUserMappings` 均返回 `Unauthenticated`。接入 CodeHub 前，站点、映射、项目与成员记录数均为零。

## 1.18.5 生产迁移与验收

2026-12-31 16:41:54 至 17:00:17 UTC 为本次维护窗口，约 18 分 22 秒，截止到正式入口就绪检查通过。集群从 1.14.11 的格式 29 升至 [v1.18.5](https://github.com/zhubby/OpenGit/releases/tag/v1.18.5) 的格式 35。Core、Web 与导入进程都运行标签提交 `0dd6c41` 对应的镜像。Core 和导入进程的程序来自标签 CI 的 AMD64 包，Web 从同一提交构建。逐一比对运行时镜像摘要与 [Core 配置](../deploy/cluster-opengit.yaml)、[Web 和导入配置](../deploy/cluster-web.yaml)。Helm 修订号分别为 Core 64、Web 104、数据库 1。数据库 Pod、三个 PVC、六个 Service 和七个运行时 Secret 均保留。

### 停写、恢复与迁移

1. 确认合并、导入、Webhook 和邮件队列排空。依次停 Web、导入进程和 Core，保留 PostgreSQL 在线。对同一停写点的数据库原生归档、应用卷、会话卷、配置和密钥完成 35 项 SHA-256 校验。两个 Web SQLite 库的完整性及外键检查通过。格式 35 删除历史片段，升级前已单独导出并逐条核对 4 条片段及 5 个版本。
2. 在隔离副本上用原生产镜像恢复并校验格式 29。另一副本连续迁移两次，执行完整性校验，确认原有字段及 2,256,110 条非片段搜索文档一致。恢复资料保存在仓库之外的私有目录。回退须使用同一停写点的原生归档、卷、密钥和旧程序，先保全切换后的新写入。旧导入镜像的原始引用已失效，回退时需使用另行保存并验证可拉取的副本。
3. 正式包首次在生产执行格式 35 时，重建搜索文档超过 60 秒。确认事务回滚至 29 且无在途写入后，在停写备份副本上验证[主线迁移时限修复](database.md#升级当前实例)。维护任务持有原卷独占锁，逐项核对卷标记及文件摘要。使用修复版离线工具经 TLS 执行迁移，约 114 秒后提交。全程保留已发布 SQL 及其校验和。
4. 首次校验任务缺少原有网络策略要求的 Core 标签，连接数据库超时。补齐任务标签后，正式版镜像在原卷上两次执行 `opengit migrate` 并完成 `opengit verify`。网络策略保持原样。对照停写点，16 张表的原有字段、最后事件 ID 及 707 个受保护文件均一致，其中包括 60 个 Git HEAD、90 个引用文件和 308 个对象文件。
5. 在只监听回环地址的临时 Core 上重建索引。16 个有默认分支的在用仓库全部成功，逐仓核对提交号和索引状态，并验证跨仓搜索命中。4 个空仓和 40 个软删除仓库未提交重建。清理临时任务后依次启动 Core、Web 和导入进程。

### 正式入口验收

- `./deploy/cluster.sh --check` 通过。正式域名的 gRPC 返回 `ready=true`、`version=1.18.5`、`database=postgres`、`schema_version=35`。Web 存活、就绪、导入套接字及挂载检查通过。验收时所有容器就绪且重启次数为零。
- 本机 Chromium 经 Tailscale 使用正式 HTTPS 域名，15 项检查通过。覆盖匿名权限、临时令牌登录、安全会话、首页、仓库列表、概览、事件流连接、代码目录、管理健康页、手册权限与中文搜索、退出和退出后拒绝访问。页面错误和意外写入均为零。
- Git HTTPS 在已有私有仓库上执行 `ls-remote`、单分支克隆和 `git fsck --connectivity-only`，远端与本地 HEAD 一致。验收后撤销临时令牌，回读确认令牌已消失并删除本地凭据文件。
- 注册策略回读为开放注册，未要求邮箱验证。生产验收未修改业务仓库，未执行对外发信、第三方导入、压力或故障注入。Git 写入和 SSH 读写见[隔离验收](validation.md#离线安装与隔离部署)。本次未验证第二台 Tailnet 设备。

## 访问入口

Web 地址为 <https://macbook-pro.civet-beta.ts.net:9451>。访问设备需要加入当前 Tailnet 并获得相应 ACL 权限。

| 服务 | Tailscale 入口 | 本机回环代理端口 | 集群 NodePort |
|---|---|---|---|
| Web | HTTPS 9451 | 30821 | 30821 |
| og / gRPC | TLS TCP 30051 | 30051 | 30051 |
| Git HTTPS | TLS TCP 30443 | 30443 | 30443 |
| Git SSH | TCP 30222 | 30222 | 30222 |

Web 链路为 Tailscale Serve HTTPS、本机 nginx、`10.169.1.239:30821`、Web Service、单副本 Web Pod。其余端口通过 Tailscale TCP 和 nginx stream 透传到同一节点的对应 NodePort，TLS 在 OpenGit 终止。没有启用公开互联网 Funnel。

nginx 只绑定本机回环地址，配置保存在 `~/.config/opengit-tailnet-proxy/compose.yaml` 与同目录 `nginx.conf`。容器以 UID 101、只读根目录运行，设置 `restart: unless-stopped`。Web 关闭响应和请求缓冲，读取与发送超时为 3600 秒，保留 `Last-Event-ID`。Origin 采用实际 Tailscale HTTPS 地址。

原有 `30820` 属于 Artifactory，其容器、配置及 Tailscale 入口保持不变。其他既有 Tailscale 入口也保持不变。

## CodeHub 只读接入验收

2026-12-22 在 `codehub-release/opengit` 将后端升级至 `9ca2191`，Helm 修订版 18。镜像摘要见 [后端部署参数](../deploy/cluster-opengit.yaml)。前后两个镜像均报告 `1.7.0-dev`。旧镜像 `e854716` 的 Health 缺少实例指纹，GetTokenIdentity 返回 Unimplemented。新版支持[只读身份和版本解析](compatibility.md)。数据格式保持 17，Web、导入进程、数据库、PVC 和运行时 Secret 未变。

使用 CodeHub v1.2.0（`28246d9a`）的服务层和内存数据库，通过 Tailscale 的 TLS gRPC 入口连接实际集群。集群 NodePort 与 Tailscale 返回相同的实例指纹。临时私有仓库通过单仓发现、预检、选仓、两轮同步、双用户路径隔离、个人令牌撤销、解绑和撤选检查。已软删除临时仓库，禁用两个临时账号并验证令牌失效。

以上为历史验收。当前主线接入要求数据库格式 36 和[站点管理协议](auth.md#codehub-站点用户映射)。接入前从目标 API 和同步进程分别验证可达性、主机名、CA 信任链与凭据轮换。

## 部署与核对

用 `./deploy/cluster.sh --check` 只读核对集群，用 `./deploy/cluster.sh --render > /tmp/opengit-cluster.yaml` 在本地渲染资源。先构建并验证镜像，再更新 `deploy/cluster-opengit.yaml` 和 `deploy/cluster-web.yaml` 中的摘要。获得授权后用 `./deploy/cluster.sh --deploy` 部署 Core 和 Web。只更新兼容的 Web 镜像时使用 `./deploy/cluster.sh --deploy-web`，此时不更新 Core 和数据库。

脚本核对 API 地址、`kube-system` UID、既有 PVC 和 Secret，不重装数据库 Chart、创建本机实例、生成凭据、删除 PVC 或回滚数据库格式。涉及[数据格式升级](database.md#升级当前实例)时，先停写，再对数据库、应用卷和 Web 会话卷做配套备份并校验。脚本不自动执行这些步骤。若停写时将副本数调至零，须分阶段核对副本数和 Helm 状态，确认新核心就绪后再恢复 Web，见 [1.9.0 部署记录](#190-组织设置成员管理与格式-22)。

用 `~/.config/opengit-k8s/10.169.1.237/og admin stats --json` 核对集群。客户端使用独立的受保护登录配置，直连 Tailscale gRPC 入口，无需 SSH 隧道。客户端需要信任该目录的 `pki/app-ca.crt`。不得将个人令牌、CA 私钥或数据库连接串提交到仓库。

Git HTTPS 使用内部 CA 和个人令牌，SSH 使用已登记的个人公钥。示例中的仓库须已存在。

```sh
GIT_SSL_CAINFO="$HOME/.config/opengit-k8s/10.169.1.237/pki/app-ca.crt" \
  git clone https://macbook-pro.civet-beta.ts.net:30443/owner/repository.git
git clone ssh://git@macbook-pro.civet-beta.ts.net:30222/owner/repository.git
```

## 持久化与恢复

沿用已有 `opengit` StatefulSet、`opengit-db` PostgreSQL 和原始 PVC `data-opengit-0`、`data-opengit-db-0`，两个卷均为 20 GiB。Web 使用独立的 `opengit-web-data` 1 GiB RWO 卷，保存加密会话、幂等记录和 SSE 游标，保持单副本。

运行时 Secret 包含 `opengit-tls`、`opengit-postgres`、`opengit-web-ca` 和 `opengit-web-session`。会话密钥必须是 Base64 编码的 32 字节随机值。Web CA 独立引用公开根证书，服务端 Secret 只包含 TLS 证书和私钥。

本轮升级前的 PostgreSQL 自定义格式备份、应用卷归档、旧 Helm values/manifest 和旧 TLS Secret 保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/2026-12-19-53e19d5/`，权限仅当前用户可读。数据库备份已通过 `pg_restore --list`，应用归档已核对目录。该目录属于集群恢复资料，不属于待删除的本机测试数据。

账号密码升级前另保存 PostgreSQL、应用卷、两份发布 values/manifest、原令牌 ID 和卷身份基线，目录为 `~/.config/opengit-k8s/10.169.1.237/deployment/2026-12-19-174001-b4beab9/`。先做在线副本，再将后端缩至零副本，通过同节点只读辅助 Pod 取得停止写入后的 `stopped-upgrade.pgdump` 与 `stopped-app.tar.gz`。已核对归档目录、数据库目录和 SHA-256，辅助 Pod 已删除。本轮没有在独立实例完成整库还原演练。恢复旧格式 12 服务必须配对使用该次停写备份，不能直接对已迁移的格式 13 执行 Helm 回滚。

升级保留了应用卷的 `postgres.id` 和 SSH 主机密钥。为 Tailscale gRPC/Git TLS 访问重新签发服务证书，保留原 CA 并添加 `macbook-pro.civet-beta.ts.net` SAN。证书有效期一年，轮换时应更新 Secret 并重启后端。需要恢复时先核对数据库格式兼容性与应用卷配对关系，再采用[数据库指南](database.md)和[运维指南](operations.md)中的恢复流程。不可把 Helm 回滚等同于数据恢复。

## 验收与限制

首次切换使用已通过 CI 的源码提交 `53e19d52575ecb25544747f8e15d615d692069aa`。后端直接采用该次 CI 的 Linux AMD64 镜像，核对镜像 revision。Web 从同一提交构建。两者均推送到集群镜像仓库并按摘要部署。当前账号密码版本见下节。

通过实际 Tailscale 地址运行的基础 P0 Playwright 验收共 9 项，全部通过且零跳过，覆盖登录、仓库和代码、中文路径、分支、归档、评论、幂等、退出和真实 SSE。另行验证 Web Pod 重建后保留登录和已签发 SSE 游标、UID 1001、只读根目录和 PVC 可写。后端受控重建后约 7.7 秒恢复 Web 就绪，原会话与 SSE 游标保留。这是单次恢复采样，期间允许短暂 502/503。Git HTTPS 与 SSH 均通过真实鉴权克隆，SSH 主机指纹保持不变。

这些结果不代表四身份 38 项高风险故障套件已经在常驻集群重跑。全局事件代次、容量耗尽等破坏性场景保留在隔离验收环境，常驻集群仅做受控重建和临时仓库验收。详细脱敏记录位于 `web/playwright-report/cluster-default-53e19d5/`。

当前后端、数据库和 Web 各一个副本，使用节点本地盘。没有跨节点存储冗余、自动异地备份或高可用承诺。访问仍依赖本机、Docker 代理与 Tailscale 在线。本轮未验证另一台 Tailnet 设备的实际访问，也未运行长时间压力测试。Context7 文档刷新因配额不可用，本轮依据项目配置、CLI 帮助和实际集群回读实施。

## 账号密码版本部署

2026-12-20 将源码 `b4beab9ddb69f2cbc9a03bab1af54c2ffe78af7a` 部署到同一命名空间。[本次 CI](https://github.com/zhubby/OpenGit/actions/runs/50518616086) 的 Web、Linux AMD64 和 ARM64 均成功。后端采用其中通过数据库回归、离线包和容器冒烟的 AMD64 镜像，Web 从该提交的干净 Git 归档构建。运行中 Pod 的 `imageID` 与下列摘要一致。

| 组件 | 仓库与固定摘要 |
|---|---|
| OpenGit | `10.169.1.237:32345/opengit/opengit@sha256:552cb050e48d17d76112e629c1e193acf00a596ad715ea71cfbc917c49ac8c34` |
| Web | `10.169.1.237:32345/opengit/opengit-web@sha256:944118696fed1f34561a2432d0cbbfc80c01a15ddbdd21a844d788f08f6cf094` |

后端 Helm revision 为 4，Web 为 3。数据库格式从 12 自动迁移至 13，新增 `opengit` 初始管理员。原 `admin` 及其两枚令牌保持，应用卷 `postgres.id` 和 SSH 主机密钥摘要不变。原有三个 PVC、数据库 Pod、NodePort、Secret 和本机入口均保留，升级前签发的 Web 会话在两个服务更新后仍可访问私有 API。镜像仍标为 `1.7.0-dev`，Chart 的 appVersion 是历史默认值，核对实际版本须使用镜像 revision、imageID 和数据库格式。

通过实际 Tailscale HTTPS 地址完成七组认证检查，覆盖 `opengit/opengit` 浏览器登录及 admin 权限、Secure/HttpOnly Cookie、320 像素注册、普通角色、退出及大小写归一化重登、改密撤销另一会话、重复注册、CSRF 和旧 Token 兼容。基础 P0 Playwright 九项再次全部通过，零跳过、零失败、零 flaky，用时约 15 秒，包含真实代码、中文路径、分支、归档字节、评论幂等和 SSE。探针与发布完成后均健康，三个常驻 Pod 零重启。

初始密码按用户要求保留为 `opengit`，没有强制首次换密，请使用 `/account/security` 立即更换。验收普通账号 `accept-5cccebc0-0ec` 已禁用且所有令牌已撤销，当前没有删除用户的产品接口，其禁用记录和密码摘要保留。临时仓库 `admin/auth-delivery-20261219175059` 已软删除，遵守七天回收期。只撤销本次验收签发的令牌，原令牌 ID 完整保留。脱敏结果分别位于 `web/playwright-report/cluster-auth-b4beab9/summary.json` 与 `web/playwright-report/cluster-p0-b4beab9/summary.json`，不提交测试产物。

本次没有在常驻集群重跑全局 epoch、容量故障和长时压力，也没有重新验证另一台 Tailnet 设备。Context7 本轮仍返回月度配额耗尽，部署依项目已有命令和实际回读核对。

## 通知铃铛版本部署

2026-12-20 将 Web 更新为源码 `3f1f8660c931e0ac10790aa2c6f908be0aaeae72`，通知入口从主导航移至顶部右侧铃铛，保留首页未读摘要。铃铛显示共享未读计数，零未读时隐藏角标，超过 99 条显示 `99+`，无障碍名称保留完整计数。小屏隐藏 LIVE/DEMO 徽标以避免拥挤。[该提交的 Web CI](https://github.com/zhubby/OpenGit/actions/runs/50549061182) 已通过类型检查、Lint、构建、探针故障、三视口回归、容器和 Helm 检查。

Web 镜像从该提交的干净 Git 归档构建，平台为 Linux AMD64，运行身份为 `1001:1001`，固定摘要为 `10.169.1.237:32345/opengit/opengit-web@sha256:1d320b0beee9543413912d43f3b155cbe01b4f1b4133de83fd9fc518b0d1a858`。Web Helm revision 为 4，实际 Pod 的 `imageID` 一致，live/ready 探针健康且零重启。此次仅更新 Web，后端仍使用 `b4beab9` 镜像，数据库保持格式 13。后端与数据库 Pod UID、三个 PVC 的 UID/卷名、Service 端口和四个运行时 Secret 的 UID/版本均未改变。

通过实际 Tailscale HTTPS 地址完成七组验收，包含升级前管理员会话保留，1440、390、320 像素下铃铛位置、44 像素点击区域、键盘进入收件箱，真实通知单条已读及刷新持久化，打开来源后角标清零，新通知经可见性刷新更新角标。结果见 `web/playwright-report/cluster-bell-3f1f866/summary.json` 和同目录 `runtime.json`，三种视口截图仅保存为本地验收产物。完整本地 fixture 回归为 90 项通过，129 项 live opt-in 按预期跳过，线上七组单独执行且全部通过。本次没有重跑完整 43 项高风险套件或长时压力。

升级前的 Web values/manifest 和资源身份基线保存在 `~/.config/opengit-k8s/10.169.1.237/deployment/2026-12-19-224019-bell/`。本次不修改数据格式，无需回退数据库，失败时可用同目录旧 Web values 恢复先前镜像，保留会话卷和密钥。验收临时普通账号 `bell-17cf9687-aa8` 已禁用，其令牌全部撤销，禁用账号记录保留。临时仓库 `admin/bell-17cf9687-aa8` 已软删除，遵守七天回收期。所有验收 Web 会话已退出，原管理员凭据保持。

## Admin 权限与真实数据部署

2026-12-20 将 Web 管理功能提交 `9fd96066c8881541f70930abd20c406a55f27717` 及小屏布局修正 `270633f5ca8c4bc39e78a98150e0e8d1a1ceb3ae` 部署到同一命名空间。两个提交的 Web CI 均通过，其中[功能提交 CI](https://github.com/zhubby/OpenGit/actions/runs/50556610918) 的 Linux AMD64、ARM64 与 Web 全部成功。修正提交的完整 CI 状态以[当前运行](https://github.com/zhubby/OpenGit/actions/runs/50557249637)回读为准。

当前 Web 固定镜像为 `10.169.1.237:32345/opengit/opengit-web:admin-270633f5ca8c@sha256:ac4b83da3cb0616e679d4271acfbfe777b77e07a6302a7c9d09609cc7337dd27`，从修正提交的干净 Git 归档构建 Linux AMD64，OCI revision 与源码一致。Web Helm revision 为 6，Pod 的 imageID 与摘要一致，live/ready 健康且零重启。后端仍为 `b4beab9`，数据库格式保持 13。后端和数据库 Pod、三个 PVC 的 UID 与卷名、Service 地址端口、四个运行时 Secret 的 UID/版本均保持。Helm 自身的发布历史 Secret 随升级更新。

真实模式的 Admin 与 Audit log 按实时实例管理员权限显示，健康页读取 Stats/GetMonitoring，审计读取 Audit 的白名单投影。页面和 BFF 逐次检查身份，普通用户及仓库 admin 不能访问实例管理数据。管理链接整页加载以重新检查权限，审计省略原始 detail，所有计数和游标保留十进制字符串精度。范围与接口见[认证说明](auth.md#web-管理员访问)。

最终本地 51 项真实验收全部通过、零跳过、零失败、零 flaky，包含旧管理员页面撤权后点击审计入口被拒绝。常规三视口回归 96 项通过，153 项 live opt-in 不计作真实验收，九类探针和 Helm 安全回归也通过。最终报告位于 `web/playwright-report/integration-local-2026-12-20T00-04-40-682Z/summary.json`。

通过实际 Tailscale HTTPS 入口完成七组 Admin 集群验收，覆盖匿名拒绝、升级前管理员会话保留、健康与 CLI 实际统计比对、真实审计白名单和游标、1440/390/320px 的管理菜单及翻页、普通注册账号的菜单隐藏和直接 API/页面拒绝。线上最终报告为 `web/playwright-report/cluster-admin-270633f/summary.json`，资源基线在同目录 `runtime.json`，截图仅作为本地验收产物。

两次线上验收各创建一个临时普通账号，`admin-accept-094bfd00-3da` 与 `admin-accept-09a709a4-498`。测试账号均通过产品接口禁用并撤销其令牌，账号记录保留。两枚临时管理员令牌已撤销，原管理员令牌 ID 全部保留，测试 Web 会话已退出，私有 Cookie 文件、令牌文件和构建目录已删除。未创建新仓库，也未修改既有账号权限。

升级前旧 Web values/manifest、资源身份与令牌元数据基线位于私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/2026-12-20-admin-235254/`。本次无后端或数据库格式变更，必要时用该目录旧 Web values 恢复原镜像，保留会话 PVC 和密钥。默认集群没有进行管理员撤权、事件代次轮换或容量耗尽等全局故障注入，也未重做跨设备和长时压力验收。

## 中英双语、个人偏好与 Fusion Pixel 部署

2026-12-20 将功能提交 `755f8239db67ad1999a16fe34c2dea7dc1da247c` 和窄屏字体修正 `5ece2d9a7670d6b74a0f6347f65340e061083fe3` 交付到同一集群。后端直接采用功能提交已通过 Linux AMD64/ARM64、PostgreSQL 和完整 57 项真实 TLS 验收的 AMD64 CI 镜像。Web 从修正提交的干净 Git 归档构建，包含全部双语词典、静态字体和新协议。镜像均为 Linux AMD64，OCI revision 与对应源码一致，实际 Pod 的 imageID 与以下摘要一致。[修正提交完整 CI](https://github.com/zhubby/OpenGit/actions/runs/50567049900) 的 Web、Linux AMD64/ARM64 和 57 项真实 TLS 验收全部通过。

| 组件 | 固定镜像 |
|---|---|
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.0-dev-i18n-755f8239db67@sha256:19629ad6a56c20d3db756a48d9f2562b5ba62632f34dc70f23d23d7c5b8f47bc` |
| Web | `10.169.1.237:32345/opengit/opengit-web:i18n-5ece2d9a7670@sha256:88fc2b15da3c80615c311f913be3195f74f41e185e2fe9020767ecfbda206b11` |

后端 Helm revision 5，Web revision 7。数据库从格式 13 升级到 14，新增本人语言偏好。先更新后端，再更新 Web。三个常驻 Pod Ready、零重启，Tailscale HTTPS live/ready 健康。原三个 PVC 的 UID/卷名、数据库 Pod、五个 Service 的 UID/地址/端口、四个运行时 Secret 的 UID/resourceVersion、应用 postgres.id 和 SSH 主机密钥摘要均不变，两个原管理员令牌 ID 精确保留。升级前签发的管理员 Web 会话在两服务升级后仍然有效。

实际 HTTPS 入口完成以下验收。

- 12 组语言和字体检查全部通过，包括匿名中英初始 HTML/metadata、普通用户管理入口隐藏与直接 API 403、偏好 CSRF/严格 JSON、真实中文表单保存、独立英语浏览器重登同账号仍中文、另一账号隔离、auto 按各浏览器解析、显式英语优先、1440/390/320px 设置页，以及字体下载被阻断时真实登录输入仍可操作。放行字体后确认 UI/mono 实际加载，ASCII 6px、中文/全角 12px，无 preload。
- 6 组独立 Admin 检查通过，覆盖匿名拒绝、真实健康与 CLI 统计一致、审计分页与白名单、三个视口的菜单/页面/分页、普通账号拒绝。
- 原 9 项 P0 全部通过，零 skipped/unexpected/flaky，约 20.4 秒。临时私有仓库通过真实 Git TLS 推送和克隆 main 与 feature/web-p0，读取中文路径、分支文件和归档，验证评论幂等与真实 SSE。
- 部署后九组资源与凭据身份回读全部通过。脱敏证据分别保存在 `web/playwright-report/cluster-i18n-5ece2d9/`、`cluster-admin-i18n-5ece2d9/` 和 `cluster-p0-i18n-5ece2d9-final/`，不提交运行产物。

备份与旧 values/manifest 位于私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/2026-12-20-011141-i18n/`。升级前在线 PostgreSQL 备份已在独立临时 PostgreSQL 17 中实际恢复，核对格式 13、六个账号和三个仓库。实际升级前又停写并取得配套的 `stopped-upgrade.pgdump` 和只读应用卷 `stopped-app.tar.gz`，核对数据库目录、归档目录及 SHA-256，辅助 Pod 已删除。实际恢复演练使用在线副本，停写配套副本完成结构与摘要检查，两种证据分别记录。恢复格式 13 后端必须配对还原此次停写数据库与应用卷，不能直接对格式 14 执行旧后端 Helm 回滚。Web 可单独恢复备份的旧 values，保留会话 PVC 和密钥。

两个语言验收账号与一个 Admin 验收账号均已禁用，令牌由产品接口撤销，其禁用记录保留。临时仓库 `admin/i18n-p0-1797732043186-6d1ddf9d` 已软删除并回读，遵守七天回收期。临时管理员令牌已撤销且实际调用被拒绝，原两枚令牌精确保留，私有临时 token/Cookie 文件已删除。没有修改既有账号的语言、权限或原仓库。自有临时测试服务、构建归档、字体下载缓存和本机镜像标签已移除，未运行全局 Docker 清理，集群镜像及私有恢复备份保留。

本轮没有在常驻集群注入全局事件代次、容量耗尽、真实暂停 TCP 慢读或长时压力，也没有另一台实体 Tailnet 设备访问证据。Firefox/WebKit 原生 zoom、它们的 CLS 指标及系统剪贴板写入仍未验，三引擎布局缩放、原文 DOM 选区及 Chromium 原生 zoom 已单独验证。fixture 部分相对时间保留受控字符串输入，展示层已双语化，真实事件保持原始时间戳。

## 真实协作工作流部署

2026-12-20 将本批第 1、2、3 项部署到同一集群。功能提交为 `686ed28ec4c771e1166c878d7cb5d4e4260f1d9d`，CI Git helper 修正为 `ed07b44dbb73bca35ebee6e6fd2710a162fc59a7`，通知测试初始化时序修正为 `650f48da278bb735302fbd853311f9d2e5135cd7`。[完整 CI](https://github.com/zhubby/OpenGit/actions/runs/50586059148) 的 Web、Linux AMD64、ARM64 和十二套 94 项真实 TLS 验收全部成功，零跳过、零 unexpected、零 flaky。首次 CI 发现通知测试在客户端监听器初始化前触发可见性事件，已增加真实输入交互确认并完成本地及 CI 全套复验。

后端采用 ed07b44 的 AMD64 CI 镜像，Web 从该提交的干净 Git 归档构建，两者均核对 OCI revision。650f48d 仅修改测试与目录地图，产品构建输入保持一致，因此沿用这两个固定镜像。

| 组件 | 固定镜像 |
|---|---|
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.0-dev-workflows-ed07b44dbb73@sha256:5d035181dfe33a2ac37055074aee0f9bcaeba0269a303f427fcce2691253fad6` |
| Web | `10.169.1.237:32345/opengit/opengit-web:workflows-ed07b44dbb73@sha256:b3c5f3b6bf8b81b6db0d2ee6bb2051e93a729a8cccabff24aa299947a2efbee4` |

先更新后端，再更新 Web。后端 Helm revision 6，Web revision 8，数据库发布仍为 revision 1、格式 14，无数据库迁移。三个 Pod Ready、零重启，实际 imageID 与固定摘要一致，Web live/ready、TLS gRPC 与 Tailscale 入口健康。

本次实际 HTTPS 入口完成以下检查。

- 13 组协作检查通过，包含升级前管理员会话保留、普通账号 Admin 拒绝、浏览器建仓及 README、Issue 创建编辑指派关闭重开、MR diff 与独立评审者批准和确认合并、组织成员及团队继承、最后 owner 保护、发布附件逐字节和 SHA-256 下载。Issue、MR、仓库权限、组织与 Release 五类页面均通过 en/zh-CN × 1440/390/320px 检查，共 30 张截图。
- 6 组独立 Admin 检查通过，包含匿名及普通账号门禁、真实统计和审计白名单、三个视口及审计分页。验收脚本修正了等待页面更新的时序，Issue 指派显示后才执行下一次状态写入，审计翻页等待新页 ID 完成，修正提交为 `4724578d6e62b2948446164e56dfd5e5ea2f9aca`。产品镜像未改变。[修正提交完整 CI](https://github.com/zhubby/OpenGit/actions/runs/50587808026) 的 Web、AMD64/ARM64 和 94 项真实 TLS 也全部成功。
- 原 P0 9 项全部通过，零跳过、零 unexpected、零 flaky，约 19.4 秒。使用独有临时私有仓库，通过真实 Git TLS 推送及克隆 main 和 feature/web-p0，覆盖中文路径、归档字节、评论幂等和 SSE。
- 64 项数据及资源检查全部通过。原 47 张表的 97 行逐行保留，包含原账号权限、密码摘要、语言偏好、仓库、Issue、评论与 epoch。三个 PVC UID/卷名、五个 Service UID/地址/端口、六个运行时 Secret UID/内容摘要、数据库 Pod UID、应用 postgres.id 与 SSH 主机密钥保持。Helm 自身历史 Secret 按正常发布流程增加。

最终脱敏报告位于 `web/playwright-report/cluster-workflows-ed07b44-final/summary.json`、`cluster-admin-workflows-ed07b44-verified/summary.json` 和 `cluster-p0-workflows-ed07b44/summary.json`，运行身份与资源在 `cluster-workflows-ed07b44/runtime.json`，独立清理回读在 `cluster-workflows-ed07b44-final/cleanup.json`。两轮成功 CI 的脱敏报告已下载至 `web/playwright-report/ci-workflows-650f48d/` 和 `ci-workflows-4724578/`。这些运行产物不提交。

升级前在线 PostgreSQL 副本、应用卷在线归档、旧 values/manifest 和私有数据基线位于 `~/.config/opengit-k8s/10.169.1.237/deployment/2026-12-20-125141-workflows/`。数据库归档通过目录检查，应用归档通过目录及 SHA-256 检查。本轮没有停写配套快照或独立恢复演练，不能将在线副本视为已验证的完整恢复。数据库格式未改变，必要时先恢复旧 Web values，再核对后端格式兼容性，保持卷与运行时 Secret。

包括失败复验在内，本轮九个临时普通账号均禁用，数据库回读其令牌余量为零。四个独有临时仓库均软删除并回读，遵守七天保留期，一个空临时组织已删除。临时管理员令牌已撤销，实际 Profile 与对应 Web 会话均被拒绝，原两枚管理员令牌 ID 精确保留，私有 token 和 Cookie 文件已删除。禁用账号及软删仓库的记录按产品保留规则继续存在。本机本批 CI 下载解包目录、测试凭据与四个自有镜像标签均已移除，未运行全局清理，集群镜像和私有恢复资料保留。未修改既有账号、权限、语言或原仓库。

本批第 4、5 项未实施。Release Web 已支持创建、编辑、发布和附件上传，附件上限 1 GiB，执行流式长度与 SHA-256 校验。Issue 时间线当前最多读最早 200 条并提示缺口，发布数量较大时的首屏性能未压测。常驻集群未注入全局 epoch、容量耗尽或慢读故障，完整隔离环境承担这些高风险测试。本轮没有另一台实体 Tailnet 设备、长时压力或多副本 HA 的验收证据。

## Release Web 发布与附件上传部署

2026-12-20 在真实 Tailscale HTTPS 入口完成 Release 写入验收。源码提交 `c5ae647170259b382bc05f7a3335b5aae2bd2a60`，部署清单提交 `d5de3f79694401a076edf0fc2018eac481629548`。Web 镜像为 `10.169.1.237:32345/opengit/opengit-web:release-c5ae647@sha256:b5c2e0d5ef24a0c786c2bc8659c71a84714d4b142efc3376fd983b613f21bcff`，Helm Web revision 9，后端 revision 7。Web Pod Ready、重启 0，PVC、Service、会话 Secret 和数据库保持原身份，`/api/live`、`/api/ready` 与入口 `https://macbook-pro.civet-beta.ts.net:9451` 均通过。

真实入口脚本创建唯一临时普通账号和私有仓库，先用真实 gRPC 生成草稿，再通过浏览器 BFF 创建第二个草稿、使用中文文件名 `集群浏览器 artifact.bin` 流式上传 49,152 字节，回读 `a7d5dff33a239b6e74de4b0881c783974e7f46b5953357f58c2568445391cfcf`，发布后通过 BFF 下载并逐字节核对。草稿发布前可见性和发布后详情均通过，临时仓库从可见列表移除，账号通过管理员 CLI 禁用且令牌撤销，回读 `disabled=true`、`active_streams=0`。脱敏报告为 `web/playwright-report/cluster-release-c5ae647/summary.json`。

本次验证覆盖单 Web 副本、PostgreSQL、真实 HTTPS/Tailscale、Release 创建编辑发布、中文附件名、流式上传、摘要和下载。未覆盖多副本 HA、长时压力、外部 Ingress、跨设备 Tailnet 和 1 GiB 极限文件的实体网络传输。

## GitHub 和 GitLab 仓库导入部署

2026-12-21 部署功能提交 `81100b6` 和清单提交 `04f564c`。三份 AMD64 镜像使用标签 `imports-20261221-035111`，实际运行摘要与[核心配置](../deploy/cluster-opengit.yaml)及[Web 配置](../deploy/cluster-web.yaml)一致。Web 构建保留原线上首页、组织创建和提交统计等界面改动，这些既有页面差异未并入导入提交。核心 Helm revision 8，Web revision 12，数据库 revision 1、格式 14。三个 Pod 就绪且无重启，Web 和导入进程在同一 Pod 中。三个 PVC 的 UID 与卷名、四个运行时 Secret 的 UID 与资源版本均未改变。

在 Tailnet 上打开[个人凭证管理](https://macbook-pro.civet-beta.ts.net:9451/account/credentials)或[导入仓库](https://macbook-pro.civet-beta.ts.net:9451/new/import)。凭证按用户和来源加密保存，本环境从既有 Web 会话密钥分域派生加密密钥。更换密钥前请阅读[导入指南](imports.md)。Web 与导入进程通过受限套接字通信，导入进程使用 UID 1001，没有挂载会话卷。导入临时目录随 Pod 更换而清空，任务和个人凭证保存在原 Web 持久卷。

现场通过 live/ready、Tailscale HTTPS 以及集群内核心 Git HTTPS 和 gRPC 证书校验。普通账号浏览器验收 7 组通过，覆盖建立会话、凭证新增、替换后刷新、确认删除、导入能力和空队列、320 像素页面及非法地址提示、请求拒绝未登记来源且任务数保持为零。使用随机测试值，未向第三方发送。已核对凭证清空、会话退出、注册令牌撤销及临时账号禁用。集群外网 HTTPS 请求此前超时，本轮跳过真实公网导入，未改集群出口。隔离测试范围见[验收记录](validation.md)。

更新之前的 Helm values、清单、在线 PostgreSQL 备份、应用卷归档和 Web 会话库副本位于本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/pre-imports-20261221-034652/`。已验证归档目录、SQLite 完整性及文件摘要，未进行停写快照或恢复演练。回退时先核对在途任务，恢复上一版 Web 配置，再按需回退核心，保留原有卷和密钥。

## OpenGit 1.7.1 发布部署

2026-12-23 完成 OpenGit 1.7.1 的源码提交、标签发布和集群部署。功能提交为 `1ddc392161430214cac5911d39b4d3f6abd3d96b`，部署清单提交为 `2ccf2b7`。正式 GitHub Release 为 [v1.7.1](https://github.com/zhubby/OpenGit/releases/tag/v1.7.1)，包含 Linux AMD64/ARM64 离线包、Docker 归档、协议文件和 `SHA256SUMS`。标签 CI 的 Web、Linux AMD64、Linux ARM64、Web live integration 和 publish 均成功。

集群镜像来自 CI 通过的 GHCR 1.7.1 核心镜像，以及同一源码构建的内部 Web 和导入进程镜像。部署固定摘要如下。

| 组件 | 固定镜像 |
|---|---|
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.1-1ddc392@sha256:df7f0c248eddf1b76d37e4c6677e9ac41e9fac8041ea9a5ff11be2ee4881e267` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.7.1-1ddc392@sha256:1b1b4212aea7bbf51a6fe9102bd78ed2235d3f6b3dc5336fc525b45d0b47b03b` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.1-1ddc392@sha256:5eef6cea3ed3a55aef6532e59110ae4a33630ef14d47f4d76432cf7e93931200` |

核心 Helm revision 为 24，Web Helm revision 为 34。核心、Web、导入进程和 PostgreSQL 均为 Ready，Pod 重启数为 0，三个 PVC 均为 Bound。`deploy/cluster.sh --deploy` 的 Helm 等待、Web live/ready、PVC 回读和 Tailscale `/api/ready` 均通过，入口返回 `ready=true`。

部署后的真实浏览器验收通过登录页终端 logo 区域、顶部搜索框作为唯一 Explore 入口、聚焦后搜索框扩展、空查询资源下拉、名称模糊匹配和选择仓库后打开资源页。未发现 `Explore` 顶部入口或登录页废弃的状态和控制面连接装饰文案。

本轮未在常驻集群执行全局事件代次、容量耗尽、慢读队列或长时压力注入，也未验证另一台 Tailnet 设备。

## OpenGit 1.7.2 产品概念清理发布部署

2026-12-23 完成产品层旧概念清理并发布 OpenGit 1.7.2。源码提交为 `e7e950f`，清理功能提交为 `511eec2`，版本提交为 `33b91bb`。正式 GitHub Release 为 [v1.7.2](https://github.com/zhubby/OpenGit/releases/tag/v1.7.2)，tag CI 的 Web、Linux AMD64、Linux ARM64、Web live integration 和 publish 全部成功。

| 组件 | 固定镜像 |
|---|---|
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.2-e7e950f@sha256:85c48592d47e3ad856aa7e80eaf4fd5d9f98179c73b2d9763b0eccdd1b9b272b` |
| Web 基础镜像 | `10.169.1.237:32345/opengit/opengit-web:1.7.2-e7e950f@sha256:9cc7609399b3644af6784491628e9e5fe69800be29944794a5c8fe3c50e97580` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.2-e7e950f-amd64@sha256:45732177d55bbd3b91aee0a5f8a422c13c59f069fd532e2280423e71379d290c` |

本批移除 Web 产品代码、翻译字典、CSS、测试、预览资源和文档地图中的旧概念，首页内部命名统一使用 home，组织创建提示改为组织概览。后续部署清单修订修正 Linux AMD64 导入进程镜像并同步清理后的手册，最终部署清单固定清理后的手册叠加镜像。本次部署回读确认核心、Web、导入进程和 PostgreSQL 均 Ready，Pod 重启数为 0，三个 PVC 均为 Bound，live/ready、Tailscale `/api/ready` 及真实登录页和顶部搜索交互均已回读通过。

## 本机清理结果

旧本机 `opengit-opengit-1` 容器和专用 `opengit_data` 卷已删除。删除前只读核对其数据库仅有一个测试账号和令牌，仓库、Issue、评论均为零。`deploy/secrets/`、两个 `odyssey-live.*` 目录、旧 BFF Playwright 数据、测试构建临时目录及 33 个 OpenGit/Odyssey 本机镜像标签均已删除，当前交付的临时令牌、克隆和数据库副本也已移除。其他项目容器和数据保持不变，OpenGit 本机仅保留访问代理及集群客户端/恢复资料。Docker 构建缓存和共享基础层未执行全局清理。

## 导入任务池修订部署

2026-12-21 将 Web 任务池实现提交 `331bc064a130951fa2ca05c59537193733a7679c`、容量修正提交 `70a0158e6b862b64b0bbf3d017da35fe6a2fb434` 和部署清单提交 `2f92374` 部署到同一集群。Web 从 `70a0158` 的干净归档构建 AMD64 镜像，固定为 `10.169.1.237:32345/opengit/opengit-web:taskpool-70a0158@sha256:5ca84752c571a6a4fb339f1ddb92e5780ee0909286ed7dc81329762884898daa`。核心仍使用导入版本镜像，导入进程镜像未改变。核心 Helm revision 10，Web revision 14，数据库 revision 1、格式 14。

Web 进程使用 2 个执行槽和 18 个排队或执行任务的全局上限，每个账号最多 5 个排队或执行任务。任务先持久化为 `queued`，由进程级 FIFO 任务池执行，排队取消、重复入队、失败释放槽位、过期租约和会话失效收敛均有回归。页面对每个任务独立轮询，长任务不会锁住新任务表单或其他任务操作。部署后 Web 与导入进程 Pod 均 Ready，重启数为 0，三个 PVC 和四个运行时 Secret 的身份保持不变。`deploy/cluster.sh --deploy` 的 Helm 发布、集群内 Web live/ready 和 Web 部署回读通过。此前版本的 Tailscale `/api/ready` 与 `/repos/import` 入口回读通过，但容量修正版发布后的最终复测因本机无法解析 `macbook-pro.civet-beta.ts.net` 而未完成。

本地验证包括 `npm run typecheck`、`npm run lint`、`npm run check:i18n`、生产构建、完整 Web 回归 381 项通过和 285 项按现有配置跳过，以及任务池和导入存储 11 项回归全部通过。隔离导入集成通过，Git 引用 4 条、LFS 512 字节、历史映射 7 条、排除 3 条，断点恢复和凭证流程通过。集群外直连 GitHub 与 GitLab 的 HTTPS 仍超时，未配置获准的出站代理，因此本次部署未在常驻集群执行真实公网导入，相关边界保持不变。

集群验收临时令牌已撤销，临时 SSH 公钥已删除，原管理员令牌保留。临时仓库 `admin/cluster-acceptance-20261219` 已软删除，不再出现在普通列表中。OpenGit 的七天回收保留期仍有效，未通过直接修改数据库绕过保留期。

## README 渲染、源码高亮与克隆菜单部署

2026-12-22 将 Web 提交 `107831c3b744c2111a66f5b41885986edb954a27` 和部署清单提交 `6b2a9d673cba2de48ae1af5cc9080042b0135a62` 推送到 `main`，并部署到 `codehub-release/opengit`。Web 镜像为 `10.169.1.237:32345/opengit/opengit-web:code-107831c@sha256:2e9aae34d452561d135f2a94136578e3f1d98c4e0500f8540f0126efa6954ac9`。Web Helm revision 为 27，核心 revision 为 19，数据库 revision 为 1，数据库格式保持 17。Web 与导入进程、OpenGit 和 PostgreSQL 均 Ready，Web Pod 重启数为 0。原有三个 PVC、运行时 Secret 和服务端镜像保持不变。

`deploy/cluster.sh --deploy` 完成 Helm 等待、Chart lint、Web PVC 回读、live/ready 探针和 Tailscale `/api/ready` 检查。部署后通过临时仓库 `admin/deploy-check-107831c` 验证 README Markdown 标题、链接、代码页面和分支归档。代码页展示 HTTPS 地址 `https://macbook-pro.civet-beta.ts.net:30443/admin/deploy-check-107831c.git` 与 SSH 地址 `ssh://git@macbook-pro.civet-beta.ts.net:30222/admin/deploy-check-107831c.git`。复制按钮写入的 HTTPS 文本与输入框一致，当前分支归档包含 README 和源码文件，使用该 HTTPS 地址的真实 Git 克隆成功并回读提交 `dc5634d71fdc239e2531909513aa3b2e5a10e1fe`。临时仓库随后软删除，已从普通仓库列表消失。浏览器请求上下文登录后通过 BFF 退出，HTTP 状态为 204。

源码高亮、README 渲染、HTTP(S)/SSH 克隆菜单与当前分支归档已在本地生产构建、300 项 fixture 回归和 103 项隔离真实集成测试中验证。常驻集群本轮没有运行全局事件代次、容量耗尽、慢读队列或长时压力故障注入，也没有另一台 Tailnet 设备验收证据。

## 首页统计与个人设置恢复部署

2026-12-21 首次恢复提交 `e1ab80c` 将首页个人活动统计、打开的 MR 摘要、个人设置账户安全区块、登录方式切换和组织创建入口纳入 Web。部署清单提交 `aecfc45` 使用镜像 `10.169.1.237:32345/opengit/opengit-web:ui-e1ab80c@sha256:75fec9e83f7b2a280f2837542ad7bfc2f3ac1afb8fa1dd0f3498e65a010e9031`。

验收发现空仓库读取提交日志可能返回 404，且首页 MR 统计只读单页并混入关闭项。修复提交 `47730af` 对空仓库降级为空贡献记录，并按 `state=open` 追完 MR 分页。部署清单提交 `47565de` 使用镜像 `10.169.1.237:32345/opengit/opengit-web:ui-47730af@sha256:4a30d136dfebb75c82094a9470cd7a010747d0571a2fee942b2c2da12c6ab2ee`。当前 `opengit-web` Helm revision 为 16，Pod `opengit-web-6f5699bcff-lk7tv` 的 Web 与导入容器均 Ready、重启数为 0，核心和数据库工作负载保持原镜像、PVC 与运行时 Secret。

本地 Web 闸门为 typecheck、Lint、i18n 检查、生产构建和 381 项 fixture 回归通过，285 项 live 用例按现有配置跳过。真实 Tailscale 入口回读 `/api/ready` 为 `ready=true`，浏览器确认首页显示 `PERSONAL ACTIVITY`、仓库/Issue/MR/贡献统计，`/account/preferences` 显示语言和账户安全设置。GitHub 推送通过本机 HTTP 代理完成，远端 `main` 与本地提交 `47565de` 一致。该批次之外未提交的 Webhook/协议改动未纳入本批提交或镜像。

## Admin、组织详情与登录页部署

2026-12-23 完成本批 Web UI 改动。源码提交为 `19fb5cb3bdfffe9aa3c39cfc33cbcc2852d1dd3d`，Web 镜像为 `10.169.1.237:32345/opengit/opengit-web:ui-19fb5cb@sha256:d5dae9d6f8e883cb94dfc8e35cfc7e69d1b9b709b6c645c2ffd21cf01bb67e98`。本批将 Admin 入口移入管理员个人菜单，将审计日志移入个人设置 `/account/audit`，新增组织详情与组织仓库列表，并将登录页改为左右分栏、代码逐字打印和 TypeScript/Rust/Go/Python/Bash 切换。

部署前通过 typecheck、lint、双语词典检查、生产构建、部署模板安全回归、Helm lint 和 96 项桌面 Playwright 回归。部署使用 `codehub-release/opengit`，保持 OpenGit、PostgreSQL、导入进程、三个 PVC 和运行时 Secret 不变。集群部署后 Web、导入进程、OpenGit 和 PostgreSQL 均 Ready，Web live/ready 探针与 Tailscale `/api/ready` 回读通过，Web Pod 重启数为 0。

GitHub `origin/main` 推送在本机两次尝试均因连接 `github.com:443` 超时未完成，远端仍需回读提交 SHA。内部 HTTP registry 镜像推送和 Kubernetes 部署已完成，源码提交与部署清单提交均保留在本地 `main`。

## 登录页一体化视觉修订部署

2026-12-23 将 Web 源码提交 `c4e19d2` 推送到 `main`。本次移除登录页的控制面连接装饰状态，将代码展示与认证表单收束到同一终端外壳，加入 TypeScript、Rust、Go、Python 和 Bash 的自动循环逐字打印、轻量语法高亮与无滚动条样式。镜像从该提交的干净源码目录构建 Linux AMD64，固定为 `10.169.1.237:32345/opengit/opengit-web:ui-c4e19d2@sha256:31c1d6333f3e68a7558365c974456247a1587e00d570afe5812ef3ab27202d6f`。

本地通过 `npm run check:i18n`、`npm run typecheck`、`npm run lint`、生产构建，以及桌面和移动端 `prototype + i18n` 共 170 项 Playwright 回归。首次发布后线上回读发现已废弃的 `showcaseConnected` 词典键仍被序列化到登录页 HTML，已在英中词典中删除。修订源码提交为 `169fc9f`，镜像更新为 `10.169.1.237:32345/opengit/opengit-web:ui-169fc9f@sha256:2a6293c2cc4479fd3f364953c2ea70bdadb8bbf6277eef0f78645aa6db602c33`。最终部署使用 Web Helm revision 31、OpenGit revision 23。Web、导入进程、OpenGit 和 PostgreSQL 均 Ready，Web Pod `opengit-web-5b8d5b9d54-bk99l` 重启数为 0，运行中的 Web imageID 与固定摘要一致，`/api/live` 和 `/api/ready` 均通过。真实 Tailscale `/login` 回读包含统一登录外壳和代码展示标记，不再包含 `showcaseConnected`、`Control plane connected` 或 `控制面已连接`。

## 仓库设置分栏部署

2026-12-23 从源码提交 `ca67c8d` 构建 Linux AMD64 Web 镜像，部署清单提交 `95e1d03` 固定了 `10.169.1.237:32345/opengit/opengit-web:ui-ca67c8d@sha256:a4b8c1694217d069d99d51da54c8bf0ab3719c9ddbb62572ee3cc3a1b5c78ba0`。与升级前清单比对后，仅升级 `codehub-release/opengit` 的 Web 至 Helm 修订版 32。运行中的镜像摘要与清单一致。OpenGit 和 PostgreSQL 分别保持修订版 23 和 1，导入进程镜像、三个 PVC 和四个运行时 Secret 保持不变。

本地通过 10 项隔离 TLS 仓库测试和 6 项演示模式路由保护测试。上线后，集群与 Tailscale 的存活和就绪探针均通过。通过 Tailscale HTTPS 在临时私有仓库验证了桌面左右分栏、常规与 Webhooks 切换、前进后退保留草稿、刷新恢复标签及 320 像素宽度下的顶部导航。验收未保存表单或创建 Webhook。会话已退出，临时令牌已撤销，临时仓库已软删除并按产品保留期处理。

## 管理员手册与 React Bits 动效部署

2026-12-23 从源码提交 `623d4dc` 构建 Linux AMD64 Web 镜像，清单提交 `d58ec58` 固定 `10.169.1.237:32345/opengit/opengit-web:ui-623d4dc@sha256:5a854b666c9a1064401fe1f00bad2e073f275c45126336f662842c2c29855fbc`。升级前核对无活动导入，渲染清单仅 Web 镜像变化。升级后 Web 为 Helm 修订版 33，两个容器均 Ready，运行摘要与清单一致。OpenGit 和 PostgreSQL 保持修订版 23 和 1，后端 Pod、导入进程镜像、三个 PVC、四个 Secret 和服务端口均未变化。

实例管理员从个人菜单进入管理面板，点击「使用与运维指南」打开 `/docs/index.html`。手册收录内部部署记录，章节、图片和搜索索引均逐请求校验管理员权限。此次镜像内含构建时的 39 个章节，本次部署记录随下一次手册构建更新。

集群与 Tailscale 探针通过。通过真实 HTTPS 入口检查了首页动效和减少动态效果、管理员入口、39 个目录项、中文搜索「合并队列」、结果跳转、架构 SVG 和缺失页面。匿名访问章节转到登录，匿名和退出后读取实际搜索索引均返回 401。临时验收令牌已撤销并回读确认。

## OpenGit 1.7.3 仓库概览与全局顶栏部署

2026-12-23 完成仓库概览和全局顶栏调整并发布 OpenGit 1.7.3。功能提交为 `bc1b295805894130e146aafa8dad1d2e9aee2612`，部署清单提交为 `de51761eee1018f9b02189a48886d7110b553454`，正式 GitHub Release 为 [v1.7.3](https://github.com/zhubby/OpenGit/releases/tag/v1.7.3)。`main` 与 `origin/main` 均回读为 `de51761eee1018f9b02189a48886d7110b553454`，版本标签 `v1.7.3` 指向 `bc1b295805894130e146aafa8dad1d2e9aee2612`。

本批将仓库内容页的 Copy link 和可见 Activity 区域移除，README 主列加宽并缩小整体容器，在侧栏展示仓库介绍、默认分支、License、Stars、可见性、语言和最近 Release。全局顶栏统一高度与布局，搜索框作为 Explore 的唯一入口。登录页继续使用 OpenGit logo 区域，废弃的旧产品概念、状态和 Explore 顶部入口均不再作为产品界面或文案出现。

正式 GHCR 多架构镜像为 `ghcr.io/zhubby/opengit:1.7.3`，digest 为 `sha256:fb8865b9bde84b519ef98a7ae6d316bcb08196fe1774ffde782c87f613c7aeae`。默认集群固定镜像如下。

| 组件 | 固定镜像 |
| --- | --- |
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.3-bc1b295@sha256:fa4f8600ea3867ed1d9e1f1379dca18ba1d3e6bb1407f17aa67ff7b3cfb9d15d` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.7.3-3fcf055@sha256:7da594927eac56e9e2de6b061df1a9a0236dabb4c7075ac6a3ac57c6d6a53c51` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.3-bc1b295-amd64@sha256:b65c520c63b9884c8d7848f772caf65a2ba4674d979272652ac691dbdccea936` |

核心 Helm revision 为 34，Web Helm revision 为 44。OpenGit、Web、导入进程和 PostgreSQL 均为 Ready，Pod 重启数为 0，三个 PVC 均为 Bound。运行中的 imageID 与上表摘要一致，Tailscale `/api/ready` 返回 `ready=true`。

本地通过 `npm run typecheck`、`npm run lint`、`npm run build`、`git diff --check`、Rust clippy、全部 Rust 测试以及 267 项本地 Playwright 页面和双语回归。GitHub Actions 的 Web、Linux AMD64、Linux ARM64、104 项真实 live integration 和 publish 均通过。浏览器自动化连接在本轮不可用，因此没有把带真实登录态的仓库概览视觉回读当作已完成验收；真实入口的就绪探针和运行镜像回读已完成。

### 1.7.3 Web 修订 45

2026-12-23 使用提交 `af188f9` 构建 Web，部署清单提交为 `a2179b6`。镜像为 `10.169.1.237:32345/opengit/opengit-web:1.7.3-af188f9@sha256:6e1cf076f7317035c558cd3db8e4361ca430eadda6413b64c2290d70df6862a0`。Web Helm 修订为 45，核心仍为 34，数据库仍为 1。仅 Web 镜像变化。三个 Pod 均 Ready，重启次数为零，三个 PVC 保持绑定，四个运行时 Secret 的版本未变。

仓库页直接从仓库名称开始，保留关注、星标和后台实时订阅。概览侧栏列出仓库介绍、可见性、默认分支、实际许可文件和最近三个已发布版本。没有许可文件时不推断授权条款。宽度低于 1024 像素时，侧栏移到正文下方。在同一演示仓库和 1440 像素视口下对比修订 44 和 45，README 从 816 像素加宽至约 943 像素，侧栏从 280 像素缩至约 273 像素。新镜像在 320 至 1440 像素的七种视口下均无横向溢出。

本地通过 570 项常规测试、26 项字体与缩放测试和 104 项隔离 TLS 集成测试。集成测试使用临时私有仓库验证许可原文、草稿过滤和发布详情。Tailscale 入口通过就绪探针、登录和退出、首页与设置顶栏、仓库列表、关键词筛选、资源直达及管理员手册索引回读。验收账号没有可见仓库，未在常驻集群核验私有仓库页面。

## OpenGit 1.7.4 提交历史与差异部署

2026-12-23 发布 [v1.7.4](https://github.com/zhubby/OpenGit/releases/tag/v1.7.4)，标签指向 `d4deb11`，集群清单提交为 `17621bc`。从仓库概览、目录和文件页进入[提交历史与差异](compatibility.md#提交历史与差异)。核心、Web 和导入进程一同升级，PostgreSQL 保持格式 20。

[发布流水线](https://github.com/zhubby/OpenGit/actions/runs/51323995258)通过 Linux AMD64 和 ARM64 验证、597 项 Web 常规测试、26 项字体与缩放测试和 107 项真实 TLS 集成测试。两次 WebKit 用例在等待清除搜索按钮时超时，原标签重跑通过。主分支另以 `2193bb7` 让该测试先确认聚焦后下拉菜单已展开，再输入搜索词。

`ghcr.io/zhubby/opengit:1.7.4` 和发布时的 `latest` 均指向 `sha256:3b277f0223601c8ec39af28255c769b208323a6c01288cfba5b9293aac914465`。集群核心使用与正式发布校验清单一致的 AMD64 镜像，导入进程使用同版离线包中的可执行文件。Web 从标签源码构建，依赖按锁文件逐包校验后离线安装。

| 组件 | 运行镜像 |
| --- | --- |
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.4-d4deb11@sha256:3f23a85fcdba6cf6de8fb3d9c49dda76732859f7ee3ba89b82feded3524b63b9` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.7.4-d4deb11@sha256:ffbc2ba9ca57f3bbe2d3fcdbe4738221e9d3fe5c87e005234b1df9ad3862d806` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.4-d4deb11-amd64@sha256:00c7ad5a75ed807af5d2c3a2539cf395bc4a16330d1f8080733b72f1c5df86be` |

升级前已保存 PostgreSQL 在线备份、应用卷归档、两份 Web SQLite 在线副本和原 Helm 配置。已检查归档目录、SQLite 完整性与文件摘要，未做整库还原演练。升级后核心、Web、数据库的 Helm 修订分别为 35、46、1。三个 Pod 就绪且零重启，运行镜像摘要与清单相符。三个 PVC 的绑定、四个运行时 Secret 的版本、数据库 Pod 和服务地址端口均未改变。

通过 Tailscale HTTPS 核验存活与就绪探针、管理员手册和真实登录会话。在临时私有仓库写入两次提交，分别从 1440 像素宽的仓库概览和 320 像素宽的文件页进入历史。验证路径筛选、提交详情、变更文件过滤与折叠、统一和并排布局以及父提交跳转，页面均无横向溢出。临时仓库已软删除并回读，按回收期保留。会话已退出，退出后仓库列表接口返回 401。

## OpenGit 1.7.5 顶栏搜索与组织页部署

2026-12-23 发布 [v1.7.5](https://github.com/zhubby/OpenGit/releases/tag/v1.7.5)，版本提交为 `f2b12fa`，功能提交为 `3c40451` 和 `6aec581`，最终部署辅助与清单提交为 `3b5f412`。标签流水线 [CI 运行](https://github.com/zhubby/OpenGit/actions/runs/51351357119) 的 Linux AMD64、Linux ARM64、Web、Web live integration 和 publish 全部成功。正式多架构核心镜像 `ghcr.io/zhubby/opengit:1.7.5` 的 manifest digest 为 `sha256:f7213fbd7a2e44cbd1d10002abb636a252b30dbc06bde890de0142f7a29e350a`。

本次产品改动将搜索框放到通知铃铛旁边，聚焦时扩展到顶栏内容区，搜索下拉继续支持资源直达和模糊匹配。组织详情页左侧展示组织信息与仓库，右侧展示成员、头像和角色入口。Web 镜像从 `f2b12fa` 构建并推送到内部 registry，固定摘要如下。

| 组件 | 运行镜像 |
| --- | --- |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.7.5-f2b12fa@sha256:940b5f41583288f5b9ac12ada3c5ccd70783fc4282203bc4d499b947433ad4d5` |
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.4-d4deb11@sha256:3f23a85fcdba6cf6de8fb3d9c49dda76732859f7ee3ba89b82feded3524b63b9` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.4-d4deb11-amd64@sha256:00c7ad5a75ed807af5d2c3a2539cf395bc4a16330d1f8080733b72f1c5df86be` |

这次采用 Web-only patch 部署，因为功能改动只在 Web，正式 1.7.5 核心 AMD64 离线资产下载受外部连接限速，核心协议和数据库格式没有变化。`opengit-web` Helm revision 为 49，Web、导入进程、OpenGit 和 PostgreSQL 均 Ready，Web Pod 为 2/2 且重启数为 0，三个 PVC 仍为 Bound，运行时 Secret 未替换。运行中 imageID 与清单摘要一致，Web 为 `10.169.1.237:32345/opengit/opengit-web@sha256:940b5f41583288f5b9ac12ada3c5ccd70783fc4282203bc4d499b947433ad4d5`，核心为 `10.169.1.237:32345/opengit/opengit@sha256:3f23a85fcdba6cf6de8fb3d9c49dda76732859f7ee3ba89b82feded3524b63b9`，导入进程为 `10.169.1.237:32345/opengit/opengit-import@sha256:00c7ad5a75ed807af5d2c3a2539cf395bc4a16330d1f8080733b72f1c5df86be`。部署前恢复资料保存在私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261223-143554-v175-web/`，其中包含资源、Secret 清单、Helm values、部署清单和 SHA-256 校验。

本地通过 `npm run typecheck`、`npm run lint`、`npm run build`、`git diff --check`、顶栏与组织目录 69 项 Playwright 回归。真实 Tailscale 登录会话验证搜索框收起时紧邻通知铃铛、聚焦后扩展到顶栏内容区，顶栏搜索框是唯一的探索入口。点击组织 `opencode` 进入 `/orgs/opencode`，左侧组织内容和仓库区、右侧成员区均可见，成员 `opengit` 的 `owner` 角色正确。`/api/live`、`/api/ready` 和部署脚本的 live/ready 回读均通过。

## OpenGit 1.7.6 Web-only patch 部署

2026-12-24 发布 [v1.7.6](https://github.com/zhubby/OpenGit/releases/tag/v1.7.6)，版本提交为 `a314ebb`，Web 镜像清单提交为 `653a775`，标签流水线见 [CI 运行](https://github.com/zhubby/OpenGit/actions/runs/51424191184)，Linux AMD64、Linux ARM64、Web、Web live integration 和 publish 全部成功。正式多架构核心镜像 `ghcr.io/zhubby/opengit:1.7.6` 的 manifest digest 为 `sha256:ca66174a79acab8889ba7780b0ec2817a7341ae57960173cc5a4ad26fe93a972`。本次版本提交补齐了 v1.7.5 标签遗漏的 Web-only 部署脚本、部署目录地图、Chart 版本元数据、导入示例、发布说明和运行中摘要记录。部署仍只更新 Web，核心协议和数据库格式没有变化。

| 组件 | 运行镜像 |
| --- | --- |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.7.6-a314ebb@sha256:b157ef0466f3fe55b54a0390df87ad8329f16e27e21610488a2c8b4a005a286a` |
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.4-d4deb11@sha256:3f23a85fcdba6cf6de8fb3d9c49dda76732859f7ee3ba89b82feded3524b63b9` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.4-d4deb11-amd64@sha256:00c7ad5a75ed807af5d2c3a2539cf395bc4a16330d1f8080733b72f1c5df86be` |

部署前恢复资料保存在私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261223-195540-v176-web/`，包括资源、Web Deployment 和 Pod、Helm values/manifest、运行时 Secret 元数据、旧清单和 SHA-256 校验。执行 `./deploy/cluster.sh --deploy-web` 后，`opengit-web` Helm revision 为 50，Web Pod `opengit-web-6c5fc45fc6-pphkp` 为 `2/2 Ready` 且重启数为 0。运行中的 Web imageID 为 `10.169.1.237:32345/opengit/opengit-web@sha256:b157ef0466f3fe55b54a0390df87ad8329f16e27e21610488a2c8b4a005a286a`，与清单摘要一致。核心、数据库和导入进程均保持原版本，三个 PVC 仍为 Bound，四个运行时 Secret 的 resourceVersion 未改变。

集群内 `/api/live` 返回 `{"data":{"live":true}}`，`/api/ready` 返回 `{"data":{"ready":true,"checks":{"session":true,"opengit":true}}}`，Tailscale HTTPS 入口同样返回 ready。通过真实登录会话回读首页、顶栏搜索和组织页，搜索框未聚焦宽度约 222px，聚焦后扩展到约 1542px，下拉显示 4 个模糊匹配结果及代码搜索入口。访问 `/orgs/opencode` 后，左侧显示组织信息和仓库区，右侧显示成员区，成员 `opengit` 的角色为 `owner`。顶栏保留搜索框，未出现独立的探索入口。

本地通过 `cargo check --workspace`、`mdbook build`、`python3 packaging/check-mdbook.py`、`npm run typecheck`、`npm run lint`、`npm run build`、`git diff --check` 和顶栏/目录 69 项 Playwright 回归。浏览器验证使用默认初始管理员会话，未创建或修改业务数据。

## OpenGit 1.7.7 登录保持与跨版本验证

2026-12-24 发布 [v1.7.7](https://github.com/zhubby/OpenGit/releases/tag/v1.7.7)，版本提交为 `255c87b`，Web 镜像清单提交为 `3c1245d`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51483668252) 的 Linux AMD64、Linux ARM64、Web、Web live integration 和 publish 全部成功。发布包含 7 个附件，多架构核心镜像 `ghcr.io/zhubby/opengit:1.7.7` 的摘要为 `sha256:8b44459487787c7944055d463f3237723fa0adf4d87517ec63a7eae3ebb92d66`。

本次执行 `./deploy/cluster.sh --deploy-web`，只升级 Web，核心和导入进程沿用 1.7.4，数据库格式保持 20。以下三个运行中镜像的 `imageID` 摘要均与部署清单一致。

| 组件 | 运行镜像 |
| --- | --- |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.7.7-255c87b@sha256:a3c557429e87e4911bf9305a965371b746bd9c8617a9fe7b5c96575f6654c615` |
| OpenGit | `10.169.1.237:32345/opengit/opengit:1.7.4-d4deb11@sha256:3f23a85fcdba6cf6de8fb3d9c49dda76732859f7ee3ba89b82feded3524b63b9` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.7.4-d4deb11-amd64@sha256:00c7ad5a75ed807af5d2c3a2539cf395bc4a16330d1f8080733b72f1c5df86be` |

部署前恢复资料保存在私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261224-013535-v177-web/`，10 项 SHA-256 校验均通过。Web Helm revision 从 50 升至 51，Pod `opengit-web-b8d64f458-jlgrg` 为 `2/2 Ready`，两个容器重启数均为 0。核心和 PostgreSQL 的 Pod UID 与镜像未变，三个 PVC 仍绑定原卷，四个运行时 Secret 的 UID 和 resourceVersion 均未变。集群内探针通过，Tailscale HTTPS 的 `/api/live` 和 `/api/ready` 均返回 200，会话存储和核心连接检查均通过。

- 在隔离浏览器中通过临时个人令牌登录 1.7.6，升级前后均能访问仓库列表。Web Pod 替换后，原 Cookie、账号和最晚到期时间保持不变，访问 `/login` 自动回到 1.7.7 首页。旧会话首次访问时仍需满足原来的 30 分钟闲置期限，且保留从登录时起算的 12 小时上限。
- 在 1.7.7 重新登录时，默认勾选「保持登录 30 天」，服务端和持久 Cookie 的最晚到期时间均为 30 天后。取消勾选后切换登录方式仍保留选择，浏览器只收到会话 Cookie。退出后当前会话返回 401。撤销临时令牌后，两个测试浏览器上下文的会话和仓库请求均返回 401。临时令牌文件已清理。
- 本地 107 项真实 TLS 集成测试通过，覆盖 Web 重启和改密后多设备重新登录。连续 7 天未续期和 30 天上限通过模拟时间验证。续期条件与提前失效规则见[保持登录与撤销](auth.md#保持登录与撤销)。

## 1.8.0 个人设置、邮件通知与格式 21

2026-12-24 发布 [v1.8.0](https://github.com/zhubby/OpenGit/releases/tag/v1.8.0)，版本提交 `803d590`，部署清单提交 `c8459b5`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51495468371) 的 Linux AMD64、Linux ARM64、Web、真实 TLS 集成和发布任务全部通过。7 个附件均与 GitHub 的 SHA-256 一致。核验时 `ghcr.io/zhubby/opengit:1.8.0` 和 `latest` 都指向双架构摘要 `sha256:5b070ab48fdf49b005cc84467e8316a5cbf9d92b431988696ff5721e7f87a06e`。

在 `codehub-release/opengit` 停写备份后，先用 `deploy/cluster-opengit.yaml` 升级核心，再执行 `./deploy/cluster.sh --deploy-web` 升级 Web 和导入进程。核心 Helm 修订从 35 升至 36，Web 从 51 升至 52。PostgreSQL 发布仍为修订 1，OpenGit 数据格式从 20 升至 21。三个 Pod、四个容器全部就绪且重启数为 0。运行中的 `imageID` 与下表逐一相符。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.8.0-803d590@sha256:6a77ef8fb8e407d32b61131cf1cbd08c7e409eb446197639f65086b586e2db0c` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.8.0-803d590@sha256:329754b73d7d79a3ba8dc0ce3f594e6e914b09dd7cf3de4673a2cb9e912b46a8` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.8.0-803d590-amd64@sha256:b898f78d587f2414330960ede7e8ba62c0e56f32450ed525357b5e1b063e413f` |

### 备份和恢复

升级资料保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261224-025418-v180.HAmzoR/`。首次停写时应用卷归档传输中断，校验失败后恢复旧实例，未执行迁移。第二次使用只读挂载和分段传输，逐段及整卷核对 SHA-256。恢复时使用 `stopped/` 中配套的 `postgres.dump`、`core.tar.gz` 和 `web.tar.gz`。临时备份 Pod 已删除。三个 PVC 的绑定、四个运行时 Secret 的 UID 和资源版本、数据库 Pod 和服务地址端口均保持不变。

已在隔离 PostgreSQL 17 中分别恢复在线及停写副本，使用 1.8.0 运行两次 `opengit migrate` 和一次 `opengit verify`。格式均升至 21，账号与组织、仓库、事件、令牌的记录数在各自迁移前后一致。停写副本的会话和导入 SQLite 库均通过完整性检查。回退旧核心需要恢复配套的格式 20 备份，详见[升级当前实例](database.md#升级当前实例)。

### 线上验收

- Tailscale HTTPS 的 `/api/live` 和 `/api/ready` 均返回 200，会话和核心连接正常。TLS gRPC 返回 1.8.0、PostgreSQL、格式 21 和就绪状态。本机 Tailscale 曾停止，恢复原连接后重新核验了两个入口。
- 在 1.7.7 登录的隔离浏览器升级后仍可访问仓库列表，Cookie、账号和到期时间均未变。访问 `/login` 返回 1.8.0 首页。重新登录时核对了 30 天保持登录和仅本次浏览器会话两种选择。退出和撤销后请求返回 401。两次验收签发的临时令牌均已撤销，原管理员令牌 ID 保持不变。
- 1440 和 320 像素宽度下核验了个人资料、界面、通知、管理员系统邮箱。个人设置共用顶栏，资料页仅提供随机生成头像，界面页无保存按钮。生产系统发信默认关闭，未修改已有账号偏好或向外部邮箱发信。[邮件配置](auth.md#邮件通知)说明启用步骤。
- 本地和标签流水线各通过 108 项真实 TLS 集成测试，均无跳过或不稳定用例。隔离环境验证了跨浏览器头像与语言同步、选择语言自动保存、临时 SMTP 接收验证码和新通知邮件。

## 1.9.0 组织设置、成员管理与格式 22

2026-12-24 发布 [v1.9.0](https://github.com/zhubby/OpenGit/releases/tag/v1.9.0)，版本提交 `ffc147b`，部署清单提交 `9d3123d`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51526374736) 的 Web、Linux AMD64、Linux ARM64、真实 TLS 集成和发布任务全部通过。两个架构的离线包、容器归档和两份协议文件通过 `SHA256SUMS` 校验，7 个附件与 GitHub 的 SHA-256 均一致。发布时 `ghcr.io/zhubby/opengit:1.9.0` 和 `latest` 的双架构摘要均为 `sha256:ac499a343f1eca7173ca74f795fea89c335b2d0411afebc4487d87ac02e86b25`。

核心使用标签流水线的 AMD64 镜像，导入镜像从同次离线包构建，两者均已核对二进制。Web 使用同版源码、锁文件对应的离线依赖和 mdBook 0.5.4 生成的管理员手册。三个镜像均已推送到集群私有仓库，运行中的 `imageID` 与下表的摘要逐一相符。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.9.0-ffc147b@sha256:030efc5c0ae07ddc2f9fa7502bb306510beb132c040469bfb4735c94dadf75f4` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.9.0-ffc147b@sha256:b159d48a15c00098365e240e386837fa22c19fff0f60dfcd4f4d8dc563a80f87` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.9.0-ffc147b-amd64@sha256:9113556630e20f6c8e4d2059de456efeaa6fcd7c56d03eaa048e32e7741a7017` |

### 停写、升级与恢复

先保存在线副本及 Helm 配置，确认没有导入任务在执行，再依次停止 Web 和核心。停写后导出 PostgreSQL，通过只读挂载分段复制两个应用卷，核对分段与整卷摘要并删除临时 Pod。配套恢复资料保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261224-062828-v190.XXeghW/stopped/`，包含 `postgres.dump`、`core.tar.gz`、`web.tar.gz` 和 `SHA256SUMS`。回退到 1.8.0 需要旧程序和对应的格式 21 备份，不能单独回滚镜像。

在线和停写副本分别在隔离的 PostgreSQL 17 中恢复，均通过两次 `opengit migrate` 和一次 `opengit verify`。格式从 21 升至 22，各副本的主体、仓库、事件和令牌数在迁移前后保持一致。停写副本的 Web 会话库和导入库均通过 SQLite 完整性检查。

在 `codehub-release/opengit` 使用 `deploy/cluster-opengit.yaml` 升级核心，Helm 修订从 36 升到 37。新核心就绪后，Web 修订 53 因停写时手动设为零的 `.spec.replicas` 与 Helm 冲突而失败，期间 HTTPS 短暂返回 502。确认部署仍使用旧镜像并恢复原单副本数后，重新执行 `./deploy/cluster.sh --deploy-web`，修订 54 成功。PostgreSQL 仍为修订 1，数据库 Pod、三个 PVC 的绑定、四个运行时 Secret 的 UID 与资源版本、服务地址和端口均未改变。

### 线上检查与隔离复测

- 三个 Pod、四个容器全部就绪，重启次数均为 0。Tailscale HTTPS 的 `/api/live` 和 `/api/ready` 均返回 200。TLS gRPC 健康检查返回 1.9.0、PostgreSQL、格式 22 和就绪状态。
- 线上停写副本的 3 条未过期会话在升级后均保留原创建时间和绝对到期时间。首次 Web 更新失败后验收脚本撤销了临时令牌，未用原浏览器完成线上跨版本登录验证。升级后新会话通过了登录跳转、默认保持登录 30 天、仅本次浏览器会话、退出及撤销检查。新版首页的页脚版本和链接正确。1440 和 320 像素宽度下核对了个人资料、自定义语言下拉和账户安全入口。临时验收令牌均已撤销。
- 线上验收账号没有可见组织或仓库。使用同版核心和 Web 镜像在本机隔离实例创建测试组织和仓库，保留应用卷、会话卷、密钥和地址，从 1.8.0 升至 1.9.0。原浏览器的 Cookie、账号、绝对到期时间不变，访问登录页自动返回新版首页。两个宽度下均验证了仓库标题的组织链接、组织设置与成员管理、创建 Release 弹窗、按 Escape 关闭及焦点返回。关闭组织邮件通知后刷新确认设置保留。
- 本地和标签流水线各通过 109 项真实 TLS 集成测试。隔离测试覆盖组织所有者写入权限、成员只读、组织外不可见、Release 创建及提交失败时保留草稿。未在生产环境修改组织成员或通知偏好。

## 1.10.0 个人主页工作台与 Star 无障碍修正

2026-12-24 发布 [v1.10.0](https://github.com/zhubby/OpenGit/releases/tag/v1.10.0)，源码提交 `cfefc8b`，部署记录提交 `a61cfe4`。最终标签 [CI 运行](https://github.com/zhubby/OpenGit/actions/runs/51577153978) 的 Web、Linux AMD64、Linux ARM64、Web live integration 和 publish 全部通过，Web live integration 通过 109 项真实 TLS 用例。主页工作台和 Star 按钮修正已恢复 `Star` / `Starred` 的稳定无障碍名称，数量继续保留在可见文本。仓库摘要接口同时返回默认分支源码类型、星标总数和最近更新时间。

本次部署使用 `codehub-release/opengit`，保留 PostgreSQL、应用卷、Web 数据卷、四个运行时 Secret、NodePort 和 Tailscale 入口。核心 Helm revision 为 39，Web revision 为 57，三个 Pod 均 Ready，四个容器重启数均为 0，三个 PVC 仍为 Bound。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.10.0-cfefc8b@sha256:ddd142c06b43cc74a672ef46f5e14716715949da1456ef29802f792a05bc77bf` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.10.0-cfefc8b@sha256:8f302f9c2483d1e892a050a613b3247338700f0bc1f49fc87804f64cf99f3c99` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.10.0-cfefc8b@sha256:d66944d8d2e5632a363dc1ae363d1faab6fb6c35e64d9939a6a7ffb9bb96eb17` |

核心和导入进程来自同一 CI Linux AMD64 离线包，二进制、协议文件和 `SHA256SUMS` 已回读校验。Web 镜像用 mdBook 0.5.4 重新生成管理员手册后构建并推送，OCI revision 均为 `cfefc8be9ed1c959a76af39c7c4ee68d506c0811`。最终运行中的 imageID 与上表摘要一致。

部署前资源、Helm values、清单和 Secret 元数据快照保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261224-115838-v110-cfefc8b/`，最终回读证据保存在 `~/.config/opengit-k8s/10.169.1.237/deployment/20261224-121104-v110-final/`。本轮未重新制作 PostgreSQL 和应用卷的完整停写归档，升级前只做了资源与配置基线快照，数据库格式保持 22 且没有新增迁移。

### 线上主页验收

- Tailscale DNS 恢复后，真实入口 `https://macbook-pro.civet-beta.ts.net:9451/api/live` 和 `/api/ready` 均返回 200。Ready 检查中的 `session` 和 `opengit` 均为 `true`。
- 登录后的 `/repos` 页面和 `/api/repos` 回读均为 200。`opengit/opengit` 展示为 TypeScript、1 个点赞和 2026-12-22 更新时间，`opengit/test` 展示为 Markdown、0 个点赞和 2026-12-20 更新时间。切换 Most stars 后列表按真实点赞数排序。
- 使用临时普通账号创建专属仓库、开放 Issue 和开放 MR，真实主页回读到 1 个最近仓库、1 个待处理 Issue、1 个开放 MR 和 5 条活动。Personal activity 统计显示仓库、Issue 和 MR 均为 1。
- 1440、390 和 320 像素视口均通过主页区域、活动、统计和贡献网格检查，`scrollWidth` 分别等于 1440、390 和 320，没有横向溢出。临时仓库已软删除，账号已禁用，临时管理员令牌已撤销并删除。
- 本地 `prototype.spec.ts` 与 `react-bits.spec.ts` 三视口共 54 项通过、9 项按 reduced-motion 既有条件跳过。`npm run lint`、`npm run typecheck` 和生产构建均通过。

## 1.11.0 搜索升级与常驻集群真实验收

2026-12-25 将 v1.11.0 部署到常驻 `codehub-release/opengit`。升级前将核心和 Web 缩容到零，保持 PostgreSQL 运行以取得一致的停写点。PostgreSQL 使用 `pg_dump -Fc` 导出，应用 PVC 和 Web 会话 PVC 通过只读辅助 Pod 归档。备份目录为 `~/.config/opengit-k8s/10.169.1.237/deployment/20261225-v1110-search-upgrade/`，`SHA256SUMS.all` 和 `pg_restore --list` 均回读通过。恢复旧程序必须同时使用这些升级前数据库、应用卷和 Web 卷备份，不能只回滚镜像。

核心 Helm revision 从 42 升到 43，Web revision 为 63。三个运行镜像固定为以下 digest。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.11.0-f2eda0b@sha256:79f11e241de5e4d01b75a00343903e1576107ea038f014383a5c83506cdd57aa` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.11.0-f2eda0b@sha256:27d4915814ad5b1ea7783fe1f91e1129cf7a2814fa770806f88095fbe3fa20b0` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.11.0-f2eda0b@sha256:3c0c9f6efd4d5cc941006c8034ca571d9ccb510ca1b4cea9454644f131f4377b` |

部署回读显示核心、PostgreSQL、Web 和导入进程均 Ready，重启数均为 0。Health 返回 `version=1.11.0`、`database=postgres`、`schema_version=26`。Tailscale HTTPS 的 `/api/live` 和 `/api/ready` 均返回 200，ready 的 `session` 和 `opengit` 检查均为 true。正式部署参数已同步写回 `deploy/cluster-opengit.yaml` 和 `deploy/cluster-web.yaml`，Helm lint 和模板渲染通过。

### 常驻搜索验收

在 snippets 下线前的常驻集群验收中创建临时私有仓库 `admin/search-v1110-20261225104934`，推送提交 `f305c8b2cd006780ffa6d2e70bc9d5b3894fa541`，写入 Wiki 和共享片段。该段仅保留为历史证据，不能视为当前功能承诺。首次索引状态为 `missing`。全量重建任务最终为 `ready`，文档数为 21，符号索引为 ready 且包含 3 个符号。一次等待式重建请求返回 `ResourceExhausted · capacity exceeded`，但任务随后异步成功。第二次不等待重建返回 task ID，并在 2 秒后回读为 ready。这一瞬态错误已保留为部署后缺陷，不能视作客户端等待语义稳定。

- `SearchCode` 命中 3 条代码结果，签名 cursor 分页从 1 条续读到剩余 2 条。伪造 cursor 返回 `InvalidArgument`。`src` 目录和 `src/search_fixture.rs` 文件路径过滤均通过。
- `SearchSymbols` 命中 Rust `search_fixture` 函数，返回 `index_lag=false`。
- 当时的 `SearchResources` 命中 repository、code、Wiki 和共享片段。该结果属于 snippets 下线前的历史证据，当前统一资源搜索只提供 repository、code、Issue、MR、Release 和 Wiki。
- 保存统一资源查询并执行 `rerun-resources` 成功，按当前权限返回相同资源集合，`index_lag=false`。
- 临时仓库软删除后，显式资源查询返回 `NotFound`。临时 Wiki 和保存查询随仓库验收清理，管理员仓库列表回读其 deleted 时间戳。

当前管理员身份没有可见的生产已有仓库，因此没有把空的生产仓库列表误报为生产仓库搜索通过。生产已有仓库的代码、Wiki、片段和权限矩阵仍需使用具备对应仓库读取权限的账号补测。大仓库持续负载、生产故障注入和完整 Web 实例套件也未在常驻集群执行，隔离环境证据仍保留在下方演练记录中。

## 1.11.0 搜索升级隔离演练

2026-12-25 在 codehub-release 的 opengit 命名空间中使用临时 Pod、独立 PostgreSQL、临时卷和回环 gRPC。只操作新建的两个试验仓库。常驻核心镜像对应的构建 `1.10.0-d824734` 使用格式 24，正式标签 v1.10.0 使用格式 22。演练的起点为格式 24。常驻部署和真实验收见上一节。

1. 停止试验服务，复制其应用目录并用 `pg_dump -Fc` 备份。用 `pg_restore -e` 恢复到独立数据库，用原程序和对应的目录副本回读两个仓库共 4 条代码命中。
2. 用 1.11.0 候选程序升级原试验库至格式 26。保留 6 条文档，符号尚未重建时从 Git 读取并返回 `index_lag=true`。运行 `og search index rebuild --all --wait` 后两个任务成功，逐仓核对默认分支均为 ready，各有 3 条文档和 2 个符号，覆盖完整。保存的跨仓资源查询命中 4 条，无索引延迟。
3. 为第二个账号开通两仓读取，禁止其中一仓的文件路径后，命中从 4 条变为 2 条。撤销另一仓权限后，显式包含两仓的已保存查询返回 `NotFound`，可见范围内的符号查询为空。
4. 停止试验进程，在试验库把一条已完成任务设为执行中且租约过期。重启后该任务第二次领取并成功完成，管理员重跑保存查询仍命中 4 条。这一步模拟过期租约，未强制中断正在写入的数据库事务。

删除临时 Pod 后，回读常驻的三个 Pod 均就绪且重启数为 0。实际常驻升级已按上一节完成，并按[数据库升级流程](database.md#升级当前实例)保留配套备份。

## 1.12.1 仓库可见性、全局搜索与组织成员

2026-12-26 发布 [v1.12.1](https://github.com/zhubby/OpenGit/releases/tag/v1.12.1)，标签指向 `b818508`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51875943570) 的 Web、Linux AMD64、Linux ARM64、111 项真实 TLS 集成测试和发布任务全部通过。此前 [v1.12.0 构建](https://github.com/zhubby/OpenGit/actions/runs/51874963280) 因字体回退测试仍断言旧搜索地址而失败，保留原标签，未发布正式版本。

已对照 GitHub 的附件摘要核对 `SHA256SUMS` 中的六个文件，并直接校验部署使用的 AMD64 离线包、核心镜像包和两份协议文件。双架构核心镜像 `ghcr.io/zhubby/opengit:1.12.1` 与 `latest` 发布时的摘要均为 `sha256:58542451a4347abc8fe8ee99e78ef6062ffc00de1d6f6ca571d571358edb5a0d`。

### 常驻集群更新

`codehub-release/opengit` 升级前使用 `e9cb606` 核心临时构建，PostgreSQL 已是格式 27。本次没有再次迁移或修改仓库可见性。从官方 1.11.0 格式 26 升级的实例应先按[数据库指南](database.md#升级当前实例)复核可见性并停写备份，原 `internal=true` 会迁移为允许匿名读取的 `public=true`。

本次升级前无活动流或在途任务。旧 Helm 配置、资源身份和在线备份保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261226-v1120-81a5e8e/`，目录名沿用最初的候选版本。已核对 PostgreSQL 归档、两个数据卷的目录和 SHA-256，并对会话库与导入库执行 SQLite 完整性检查。在线副本分别取得，未做同一停写点备份或完整恢复演练。

核心 Helm 修订从 46 升至 47。Web 修订 69 使用的首个导入镜像因本机解包时 `umask 077` 将程序权限收紧到 `0700`，UID 1001 无法执行，导致 Web 短暂返回 502。正式离线包内两个程序均为 `0755`。恢复原权限后重新构建导入镜像，先替换故障容器恢复服务，再用 `./deploy/cluster.sh --deploy-web` 将修订 70 与实际镜像对齐。已将导入镜像字段交回 Helm 管理并通过服务端模拟更新。回退时避免使用修订 69。

[核心清单](../deploy/cluster-opengit.yaml)对应提交 `8db6d4f`，[Web 和导入镜像清单](../deploy/cluster-web.yaml)最终对应提交 `3ea52bf`。核心取自标签流水线的 AMD64 镜像，Web 从标签源码和手册构建，导入进程使用同一版离线包。三个运行容器的 `imageID` 与下表的摘要逐一相符。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.12.1-b818508@sha256:75a0028f3a3b8b4f054f5b11c41783e529cbff01d8a96e9da26a08ebe0659f6c` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.12.1-b818508@sha256:d5c14f15f82ff3d1bd8f45c97f8d49be18047a1c24fe2b3cabb612a98b802445` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.12.1-b818508-r2@sha256:eff89298c399bb22feb4d5d2554aab81800d7445ae96a5ad33787650e346d6b6` |

### 上线核对

- 三个 Pod、四个容器均就绪，最终运行的容器重启次数均为零。PostgreSQL 保持 Helm 修订 1 和原 Pod。三个 PVC 的绑定、五个运行时 Secret 的 UID 和版本、五个 Service 的地址与端口不变。
- Tailscale HTTPS 的 `/api/live` 和 `/api/ready` 均返回 200，会话库及核心检查通过。TLS gRPC 返回 1.12.1、PostgreSQL、格式 27。升级前后仓库记录与公开标记总数一致，21 个索引均就绪，无在途任务。
- 刷新升级前的已登录浏览器，直接进入新版组织列表。实测组织详情、成员筛选命中和空结果、团队与继承区域。顶栏回车进入全局搜索，组织建议直达组织详情，用户结果打开公开资料。
- 以 UID 1001 在运行容器内核对导入套接字和两个程序的可执行权限，二进制摘要与离线包相符。未在常驻集群新建导入任务或重试历史失败任务。

## 1.13.0 个人主页与近期活动

2026-12-26 发布 [v1.13.0](https://github.com/zhubby/OpenGit/releases/tag/v1.13.0)，标签指向 `2a438fb`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51883252267) 的 Web、Linux AMD64、Linux ARM64、真实 TLS 集成验收和发布任务均通过。集成验收覆盖 14 套共 111 项测试，跳过和失败均为 0。

已核对 GitHub 的七个附件摘要，并用发布的 `SHA256SUMS` 逐一校验两个架构的离线包、镜像包和两份协议文件。发布时 `ghcr.io/zhubby/opengit:1.13.0` 与 `latest` 的双架构镜像摘要均为 `sha256:84366f1707480d6e7f303ceb638b809d90086509ed993ed929ebede3d8781935`。

### 从 1.12.1 升级

升级前没有活动流或在途任务。旧 Helm 配置、集群资源信息和在线备份保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261226-v1130-2a438fb/`。已校验 PostgreSQL 归档目录、两个卷的文件清单、备份摘要，以及会话库和导入库的 SQLite 完整性。三份在线副本分别取得，未停写或做完整恢复演练。

旧核心会忽略 `ListEvents` 的 `latest` 参数。使用 `./deploy/cluster.sh --deploy` 先将核心从 Helm 修订 47 升到 48，再将 Web 和导入进程从修订 70 升到 71。切换期间旧 Web 的就绪检查短暂失败。PostgreSQL 保持原 Pod、修订 1 和格式 27。

[核心清单](../deploy/cluster-opengit.yaml)及 [Web 与导入清单](../deploy/cluster-web.yaml)对应提交 `fe89b5c`。核心来自标签流水线的 AMD64 镜像包，Web 从标签源码和手册构建，导入进程使用同版离线包。三个容器的 `imageID` 分别与下表摘要一致。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.13.0-2a438fb@sha256:9851b9b6e9846d926b835d198b3c815378f5d1764de2ac66ddd9f0a90da6b3eb` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.13.0-2a438fb@sha256:dc8370e807fc89dd4a53eb0306786d63cc97db0a8f6d0e68333336c5336b1690` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.13.0-2a438fb@sha256:a743fdd84f22861ef16cca344057c2f85ec97f7435ba05834c5d01385f525c18` |

### 常驻集群验收

- 三个 Pod、四个容器均就绪，重启数为 0。Tailscale HTTPS 的 `/api/live` 与 `/api/ready` 均返回 200，会话库和核心检查通过。TLS gRPC 返回 1.13.0。
- 三个 PVC 绑定、五个运行时 Secret 的 UID 和版本、五个 Service 的地址和端口均未改变。仓库记录仍为 47 条，其中 1 条标记公开。索引状态与升级前一致，21 条为 `ready`，26 条为 `missing`。未重建索引。
- 升级前建立的临时浏览器会话能直接打开新版主页，账号与过期时间一致。1440 和 960 像素宽时为双栏，390 和 320 像素宽时为单栏，均无横向溢出。个人设置保留语言选择，已移除布局编辑器，原布局接口返回 404。
- 验收账号可见的五条活动按事件 ID 倒排，均有操作人和仓库。两条推送显示分支与提交摘要，点击后进入提交详情。验收结束后已退出临时会话，确认会话接口返回 401，撤销临时令牌并复查有效令牌列表。
- 运行中的导入进程以 UID 1001 访问工作套接字，两个程序均可执行，摘要与离线包相符。本次没有在常驻集群创建或重试导入任务。

## 1.14.1 Git LFS 网页下载与用量

2026-12-26 发布 [v1.14.1](https://github.com/zhubby/OpenGit/releases/tag/v1.14.1)，标签指向 `26e86c6`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51893814882) 的 Linux AMD64、Linux ARM64、Web、真实 TLS 集成和发布任务全部通过。Release 包含两个架构的离线包、Docker 归档、协议文件和 `SHA256SUMS`。发布的 GHCR 双架构核心镜像摘要为 `sha256:cda2ff277caf7ed1c4bc11294a52619846d5320cd3d29b7a70ca2181ca94149b`。

### 常驻集群更新

升级前的在线 PostgreSQL、核心应用卷和 Web 会话卷副本保存在本机私有目录 `~/.config/opengit-k8s/10.169.1.237/deployment/20261226-042356-v1141-lfs/`。三个归档的 SHA-256、PostgreSQL `pg_restore --list` 和归档目录均已回读通过。本次数据库格式仍为 27，没有停写快照或格式迁移。

先升级核心，再升级 Web 和导入进程。核心 Helm revision 从 48 升至 49，Web 从 71 升至 72，PostgreSQL 保持 revision 1。部署清单中的三个 AMD64 镜像摘要如下。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.1-26e86c6@sha256:a83b06d825744c06df8424e5cee60aa23f3ae1d75bdffaf820c2632c43b28e39` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.1-26e86c6@sha256:5859c85d4d61add7b8121ba0c1fddd2e84b57a18de74bd2d282f29bb804da88d` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.1-26e86c6@sha256:51dcd634aae3de09736cfa8876f486adc0a047dbac6c237638677c2048c3003d` |

核心、Web、导入进程和 PostgreSQL 均为 Ready，四个容器重启数为 0。三个 PVC 仍为 Bound，卷 UID 未改变。运行中的 `imageID` 与清单摘要逐一一致。`/api/live`、`/api/ready` 和 Tailscale HTTPS 入口均返回成功，gRPC 健康回读为 OpenGit 1.14.1、PostgreSQL 和格式 27。

### LFS 网页验收

在常驻 HTTPS 入口创建临时私有仓库并通过真实 Git LFS 推送 27 字节对象。仓库设置页的 Git LFS 卡片显示 1 个对象、27 B 已用容量和 10 GiB 配额。代码页识别 `asset.bin` 为标准 pointer，下载接口返回 200，响应长度为 27，`x-content-sha256` 与实际 SHA-256 均为 `3e7377faa9201612ff61e039f3e39c829a185d33ea8d09749f7ccedcd5e94112`。通过访问权限页写入 `**` 读取拒绝规则后，同一下载返回 403，证明按实际路径重新执行权限检查。临时仓库软删除，临时令牌撤销，普通仓库列表已确认不再显示该仓库。

部署后没有替换 PostgreSQL、应用卷、Web 会话卷或运行时 Secret。常驻集群未执行停写迁移、全局故障注入、多副本 HA 和极限文件压力，LFS 非 pointer、损坏对象、长度不匹配和恢复回归由标签流水线的真实测试覆盖。

## 1.14.2 Web 代码页三列布局

2026-12-26 发布 [v1.14.2](https://github.com/zhubby/OpenGit/releases/tag/v1.14.2)，标签指向 `d6a996f`。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51903529752) 的 Linux AMD64、Linux ARM64、Web、真实 TLS 集成和发布任务全部通过。源码提交和 `origin/main` 均为 `d6a996fd75b71f559f9d64fb79b39e11d1e100a5`。

本次只更新 Web 工作负载，核心和导入进程继续使用 v1.14.1。Web 镜像从该提交构建并推送到集群私有仓库，清单固定摘要如下。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.1-26e86c6@sha256:a83b06d825744c06df8424e5cee60aa23f3ae1d75bdffaf820c2632c43b28e39` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.2-d6a996f@sha256:831a3cc0f910323f2585bd259a8cb2521e2a4c28074defb87f91520ff81400c2` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.1-26e86c6@sha256:51dcd634aae3de09736fca8876f486adc0a047dbac6c237638677c2048c3003d` |

执行 `./deploy/cluster.sh --deploy-web` 后，`opengit-web` Helm revision 从 72 升至 73。Web Pod `opengit-web-c97ff985c-9pqc2` 的两个容器均 Ready、重启数为 0，运行中的 Web `imageID` 为 `10.169.1.237:32345/opengit/opengit-web@sha256:831a3cc0f910323f2585bd259a8cb2521e2a4c28074defb87f91520ff81400c2`，与清单一致。核心 Pod、PostgreSQL Pod、三个 PVC 和五个运行时 Secret 均保持原有对象。`/api/live` 和 `/api/ready` 通过，ready 返回 `session=true`、`opengit=true`。

### 线上代码页验收

在 `https://macbook-pro.civet-beta.ts.net:9451/repos/admin/github-clickhouse-operator-api/tree` 使用现有管理员会话回读。桌面宽度 1672 像素时目录行的 CSS 网格为三列，实际宽度为 `404.969px 623.031px 146px`，分别展示文件或文件夹、最近提交摘要与作者短 SHA、修改时间。窄屏宽度 390 像素时网格切换为单列，三块内容按名称、提交、时间顺序堆叠，页面无横向溢出。目录行提交摘要链接和短 SHA 均可见，修改时间使用相对时间组件，超过四周的历史提交按 UTC 日期显示并保留完整时间到 `title`。

## 1.14.3 全版本发布与部署

2026-12-26 发布 [v1.14.3](https://github.com/zhubby/OpenGit/releases/tag/v1.14.3)，源码提交和 `origin/main` 均为 `e6995813fe56c88166c237a20a971f2c822b40e6`，版本标签 `v1.14.3` 指向同一提交。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/51926140552) 的 Web、Linux AMD64、Linux ARM64、真实 TLS 集成和 publish 均成功。发布作业第一次遇到 GHCR 的临时 `unknown blob`，仅重跑失败的 publish 作业后成功，未重跑已通过的构建和验收。

GitHub Release 包含两个架构离线包、两个 Docker 归档、协议文件和 `SHA256SUMS`。`ghcr.io/zhubby/opengit:1.14.3` 的双架构摘要为 `sha256:a03a9960d9ead0fd92b294456a4b08d48a797f8e22bf33177e0878ad3a7db45e`。本次部署使用同一提交和锁文件构建的 Linux AMD64 核心、Web 与导入进程镜像并推送到集群内部 registry，三个镜像均通过 registry 的 `Docker-Content-Digest` 回读。核心和导入进程通过本机 `x86_64-unknown-linux-gnu-gcc` 交叉链接，Web 使用 `web/Dockerfile` 生产构建。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.3-e699581@sha256:1405eb226e7290af9b436680ed8822648bec1d7eb52de3aafb8913f69de01c9c` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.3-e699581@sha256:df606243489baa03fb36c4b4a5a6e003857011128c35800a4ff149d102b1be4c` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.3-e699581-amd64@sha256:a959c3ea11310971e16f43dbe33d8e3c041a480488f9996a8b39648afdf76a39` |

在 `codehub-release/opengit` 执行 `./deploy/cluster.sh --deploy`。核心 Helm revision 从 49 升至 50，Web 从 73 升至 74，PostgreSQL 保持 revision 1。数据库格式保持 27，没有迁移、停写或替换现有数据卷。三个运行时工作负载均为 Ready，核心和 Web/导入进程 Pod 的重启数均为 0。运行中的 `imageID` 与上表摘要逐一一致。

三个 PVC 仍为 Bound，卷身份保持 `data-opengit-0`、`data-opengit-db-0` 和 `opengit-web-data`。`opengit-postgres`、`opengit-tls`、`opengit-web-ca`、`opengit-web-session` 与 `opengit-web-import-worker` Secret 均保留原对象。`./deploy/cluster.sh --check` 和部署后的 Helm 渲染、live/ready 验收均通过。

### 线上验收

- `https://macbook-pro.civet-beta.ts.net:9451/api/live` 返回 `{"data":{"live":true}}`，`/api/ready` 返回 `ready=true`，`session=true` 和 `opengit=true`。
- TLS gRPC 管理统计返回 `version=1.14.3`、`database=postgres`、`schema_version=27`、`ready=true`。仓库数为 48，用户数为 36，事件数为 497。
- Web Pod `opengit-web-5954cc7688-r7zbg` 的 Web 和导入进程容器均为 `2/2 Ready`，核心 `opengit-0` 和 PostgreSQL `opengit-db-0` 均为 Ready。
- Web 会话卷、TLS、CA、数据库连接和 NodePort 均保持原配置。未执行破坏性故障注入、跨节点高可用或长时压力验收。

## 1.14.5 仓库代码统计发布与部署

2026-12-26 发布 [v1.14.5](https://github.com/zhubby/OpenGit/releases/tag/v1.14.5)，源码提交和 `origin/main` 均为 `d6efe38c738d9feb80191f24138a9f9b6b33a50c`。版本流水线的 Linux AMD64、Linux ARM64、Web、Web live integration 和 publish 均成功。统计功能由提交 `a2feed5` 实现，并由 `706cecc` 修复发布版 clippy 检查，最终随 v1.14.5 发布。

统计接口和页面包含默认分支的文件数、文本文件数、代码行数、源码字节数、语言分布，以及最近 90 天的提交增删趋势。二进制文件和 Git LFS pointer 不计入文本统计，扫描限制为 20,000 个树项和 2,000 个提交，超大文本会标记截断。统计读取复用 `code:read` 权限，路径规则仓库拒绝整仓统计，避免泄露受限内容。

本次在 `codehub-release/opengit` 执行 `./deploy/cluster.sh --deploy`。第一次部署因部署前缓存的 AMD64 核心产物仍报告旧版本而使 Web readiness 返回 503，未绕过兼容性检查。随后使用显式 `x86_64-unknown-linux-gnu-gcc` 重新链接 v1.14.5 AMD64 核心和导入进程，推送修正版镜像并再次部署。最终核心 Helm revision 为 52，Web revision 为 76，PostgreSQL revision 保持 1，数据库格式保持 27。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.5-d6efe38-r1@sha256:658bf00e0b1884658ca1818715c2cc9c5c7344c5fe618f20942d6276321e2cd5` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.5-d6efe38@sha256:91459819a47e82174b9a1d3718e6f20e84795543e42ca56ca7c6e99dd196b578` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.5-d6efe38-r1-amd64@sha256:0366231a1d094ebe396f46c4eb224e6d110830700c6735efe76bc9f02f57a8b0` |

线上回读显示核心 `opengit-0`、PostgreSQL `opengit-db-0` 和 Web Pod `opengit-web-6857fbd864-vww84` 均为 Ready，四个容器重启数均为 0。运行中的 `imageID` 与上表摘要逐一一致。三个 PVC `data-opengit-0`、`data-opengit-db-0` 和 `opengit-web-data` 仍为 Bound，TLS、CA、会话和导入令牌 Secret 均保留原对象。

`https://macbook-pro.civet-beta.ts.net:9451/api/live` 返回 `{"data":{"live":true}}`，`/api/ready` 返回 `{"data":{"ready":true,"checks":{"session":true,"opengit":true}}}`，`/api/health` 返回 `ready=true`、`compatible=true`。使用现有管理员会话打开仓库统计页，页面显示 `54` 个文件、`12,005` 行代码、`358.0 KB` 源码、Go `52` 个文件占 `96%`，页面页脚显示 OpenGit `1.14.5`。统计数据来自真实仓库读取，不是 fixture。

首次 Web Helm 等待曾产生一个 `failed` 的历史 revision 75，原因是人工中止等待以修复核心版本兼容性。最终 revision 76 已部署并通过完整 `cluster.sh --deploy` 验收。未执行破坏性故障注入、跨节点高可用或极限文件压力验收。

## 1.14.7 仓库标签管理 Web-only 发布部署

2026-12-26 发布 [v1.14.7](https://github.com/zhubby/OpenGit/releases/tag/v1.14.7)，源码提交和 `origin/main` 为 `e74e0ced30a001f85fb79d863cbdc36899fcdc49`。标签流水线为 [CI and release](https://github.com/zhubby/OpenGit/actions/runs/51966675630)，包含 Web、Linux AMD64、Linux ARM64、Web live integration 和 publish。`b7949dd` 保留仓库设置中既有 Webhooks 的键盘顺序，`4c42329` 提供 Tags 标签页和 Tag 创建、更新目标、删除，`8fe8df1` 提供个人资料弹窗编辑。

本次仅更新 Web 工作负载，核心与导入进程继续使用 v1.14.5。Web 镜像从 `e74e0ce` 的干净源码和手册构建并推送到集群内部 registry，清单固定摘要如下。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.5-d6efe38-r1@sha256:658bf00e0b1884658ca1818715c2cc9c5c7344c5fe618f20942d6276321e2cd5` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.7-e74e0ce@sha256:b8340547209d75ec93f64210c72162613beb244bf655b0d70d688faf916507b5` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.5-d6efe38-r1-amd64@sha256:0366231a1d094ebe396f46c4eb224e6d110830700c6735efe76bc9f02f57a8b0` |

执行 `./deploy/cluster.sh --deploy-web` 后，`opengit-web` Helm revision 为 77。Web Pod `opengit-web-7b57bf477f-s4wwc` 的两个容器均 Ready、重启数为 0，运行中的 Web imageID 与上表摘要一致。核心、PostgreSQL、导入进程、三个 PVC 和运行时 Secret 均保持原对象，未触碰核心 StatefulSet 或数据库。

线上 `https://macbook-pro.civet-beta.ts.net:9451/api/ready` 返回 `ready=true`、`session=true` 和 `opengit=true`。使用现有管理员会话打开 `/repos/admin/github-opengit/settings?tab=tags`，页面真实显示“仓库设置”中的“常规”“Webhooks”“标签”三个标签，标签页显示标签名称、目标提交输入框和创建标签按钮，空仓库状态显示“还没有创建标签”。

## 1.14.11 通知回归修复与全量发布部署

2026-12-27 发布 [v1.14.11](https://github.com/zhubby/OpenGit/releases/tag/v1.14.11)，源码提交 `a996bdc6d5ce0ac081c9c643c4f7aaa342c601e2`，标签与 `origin/main` 指向同一提交。[标签流水线](https://github.com/zhubby/OpenGit/actions/runs/52044906605) 的 Linux AMD64、Linux ARM64、Web、Web live integration 和 publish 全部成功。Release 包含两个架构的离线包、Docker 归档、协议文件和 `SHA256SUMS`，发布为正式版本而非草稿或预发布版本。

本次发布前修复了通知实时验收中的计数文案断言，修复提交为 `26f61e1`。标签流水线运行了完整真实 TLS 套件，未使用跳过结果替代通过结果。集群部署使用同一标签流水线产物，核心、Web 和导入进程均为 AMD64 镜像，数据库格式保持 27，没有替换 PostgreSQL、应用卷、Web 会话卷或运行时 Secret。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.11-a996bdc@sha256:2cb45d609a51898dbd919a63a0ac8f57239c009bf068b72fd228814906ba5ecf` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.11-a996bdc@sha256:e2ccf4dcb78ab840b42fbc32f921fc40bc5b1ed52538cf92f16245724b56d2f0` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.11-a996bdc-amd64@sha256:93f5b5c918005b49f43336e0917e488ec7e5ee139c115226292253db5b8757b4` |

在 `codehub-release/opengit` 执行 `./deploy/cluster.sh --deploy` 后，核心 Helm revision 为 54，Web revision 为 79，PostgreSQL revision 保持 1。`opengit-0`、`opengit-db-0` 和 Web Pod 均为 Ready，四个应用容器重启数均为 0。运行中的 imageID 与上表摘要逐一一致，三个 PVC 均为 Bound，五个运行时 Secret 的 UID 和 resourceVersion 保持原对象。

- `https://macbook-pro.civet-beta.ts.net:9451/api/live` 返回 `{"data":{"live":true}}`。
- `/api/ready` 返回 `ready=true`、`session=true` 和 `opengit=true`。
- `/api/health` 返回 `ready=true` 和 `compatible=true`。

部署清单已固定到上述 v1.14.11 镜像摘要，并将 Web 的 `compatibleVersion` 更新为 `1.14.11`。本次未执行跨节点高可用、破坏性故障注入或长时压力验收。

## 1.14.11 组织详情页重设计 Web-only 部署

2026-12-27 将 Web 源码提交 `31581e7` 推送到 `main`，部署清单提交为 `e210337`。本次只更新 Web 工作负载，核心、导入进程、数据库、PVC 和运行时 Secret 保持不变。Web 镜像从提交 `31581e7` 的干净源码和手册构建 Linux AMD64，并通过内部 registry 的 `Docker-Content-Digest` 回读固定摘要。

| 组件 | 运行镜像 |
| --- | --- |
| 核心 | `10.169.1.237:32345/opengit/opengit:1.14.11-a996bdc@sha256:2cb45d609a51898dbd919a63a0ac8f57239c009bf068b72fd228814906ba5ecf` |
| Web | `10.169.1.237:32345/opengit/opengit-web:1.14.11-31581e7@sha256:efe8c84f8ac89e2db698752319b2da73e774c1f1918b3c20127272255c607ca9` |
| 导入进程 | `10.169.1.237:32345/opengit/opengit-import:1.14.11-a996bdc-amd64@sha256:93f5b5c918005b49f43336e0917e488ec7e5ee139c115226292253db5b8757b4` |

在 `codehub-release/opengit` 执行 `./deploy/cluster.sh --deploy-web` 后，Web Helm revision 从 80 升至 81。Web Pod `opengit-web-5945c8498f-gpdp8` 的 Web 和导入进程容器均 Ready、重启数均为 0，运行中的 Web imageID 与上表摘要一致。核心 `opengit-0`、PostgreSQL `opengit-db-0`、三个 PVC 和五个运行时 Secret 均保持原对象。

`/api/live` 返回 `{"data":{"live":true}}`，`/api/ready` 返回 `ready=true`、`session=true` 和 `opengit=true`，`/api/health` 返回 `ready=true` 和 `compatible=true`。

### 线上个人主页验收

使用现有管理员浏览器会话打开 Tailscale HTTPS 入口。个人主页正常显示“我的仓库”和“我的组织”卡片，当前账号可见 15 个仓库且尚未加入组织。桌面 `1440px`、移动 `390px` 和紧凑 `320px` 三种宽度均包含完整主页区块，`document.documentElement.scrollWidth` 与视口宽度相同，页面没有横向溢出。

当前线上管理员账号的组织可见数为 0，因此访问 `/orgs/infra` 返回应用预期的 404“资源不可用”。组织详情页已通过本地 fixture 的桌面、390px 和 320px 回归，线上真实组织成员与仓库数据未能在当前账号下验证。本次未执行跨节点高可用、破坏性故障注入或长时压力验收。
