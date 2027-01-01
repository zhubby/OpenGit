# deploy/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- cluster.sh 默认回读已确认的 codehub-release/opengit 环境，显式 `--deploy` 部署核心和 Web，`--deploy-web` 只部署 Web。核心沿用[部署配置上线](../docs/cluster.md#部署配置上线)的快照 ee10a0fde63d，Web 固定[Wiki 与讨论区上线](../docs/cluster.md#wiki-与讨论区上线)的快照 67b05a912904 对应的镜像摘要，独立导入进程沿用 v1.18.6（a46819b）。核心支持 PostgreSQL 独立导入心跳、按事务复用路径规则、审批撤回与历史记录兼容、幂等回执类型和 ZIP 归档。Web 支持预检确认、任务恢复、过期名额回收和按入队 ID 取消，收件箱按工作项类型跳转。提供跨页用户名检索与组织成员管理弹窗、个人公开仓库、组织像素建筑图标、组织详情与独立通知页及成员管理共用的设置导航、顶部保存通知、独立 Git 标签页及合并请求和发布创建页，支持账号邮箱登录、Git 提交作者匹配、议题富文本及标签管理，站内导航和搜索结果统一使用 GitHub 风格短路由。独立导入进程与 Web 一起支持直接使用自建 GitLab 的 HTTP 或 HTTPS 地址。持久化和 NodePort 保持不变。核心使用格式 36，支持个人主页最新仓库事件查询、搜索持久索引、Wiki、符号检索、仓库源码类型、星标数和更新时间摘要、仓库代码统计、Git LFS 按路径读取与校验、随机头像、个人和组织邮件通知、个人主页资料与置顶仓库，以及 CodeHub 站点用户映射、独立的项目授权、短期读写凭据与 Git 传输。格式 36 清除旧单仓委托及其签发凭据，升级前须验证配套停写备份。格式 35 清理历史代码片段、版本表及对应索引，升级前单独导出并验证停写备份。平台任务类型统一采用 `领域.动作` 命名。Web Chart 支持独立导入进程，cluster-web.yaml 固定向已登录用户提供手册的 Web 镜像，配置 Tailscale 的 Git HTTPS 和 SSH 克隆入口。
- compose.import.yaml 启用 Web、私有套接字和独立 Git 导入进程，向 Web 传入可选克隆入口和宿主机 Git 端口，向两个进程同步传入 GitLab 和 GHES 的可选 CA 路径，凭证库只挂载到 Web。
- compose.yaml 默认启动带 TLS、Core/Web 健康检查与独立数据目录的 SQLite 单实例，可指定宿主机目录、Web 会话卷和维护间隔。
- [test-compose-https.sh](test-compose-https.sh) 在回环 HTTPS 入口验证安全会话、管理员手册权限与构建内容、Git 读写、导入进程重启、附件、事件与版本就绪门禁。
- [test-compose-upgrade.py](test-compose-upgrade.py) 从格式 28、33 的历史 Core 和 Web 镜像启动双库实例，复制停写后的原生卷，分别用格式 36 候选升级和旧版回滚，核对实例指纹、会话、登录与 Git HEAD。
- test-compose-stability.sh 在一次性 Compose 项目中验证 Core/Web ready、初始化、重启持久化、迁移幂等、整库备份恢复和损坏快照拒绝，不连接常驻环境。
- compose.backup.yaml 挂载独立的现有宿主机目录，启用在线备份。
- compose.init.yaml 首次启动时额外挂载激活密钥。
- init-local.sh 在新目录生成仅供本地验证的证书和激活密钥。
- verify-opengit-web.sh 默认只渲染并检查 Web Helm Chart，显式 `--live` 才回读已安装的单副本和探针。
- test-verify-opengit-web.sh 验证 Git 克隆入口、导入进程与可选私有 CA 的渲染，并使用命令替身验证验收脚本的上下文边界与清理，不连接集群。
- cluster-p05.sh 运行 P0.5 探针、慢读 SSE 与恢复验收，test-cluster-p05.sh 使用命令替身回归其 context、清理和失败边界，不连接集群。
- [helm/](helm/AGENTS.md) 提供 Kubernetes 单实例部署，OpenGit Chart 可选创建 Prometheus ServiceMonitor。
- compose.postgres.yaml 为正式部署挂载外部 PostgreSQL 连接和数据库 CA。

- [test-cross-platform-restore.py](test-cross-platform-restore.py) 在两种 Linux 架构的临时容器中恢复同一快照，核对程序摘要、凭据失效、授权及数据。
- [test-upgrade.py](test-upgrade.py) 与 [upgrade_fixture.py](upgrade_fixture.py) 用格式 28、33 原程序分别准备双库样本，验证配套回滚、顺序迁移、单仓和跨库恢复、损坏拒绝。

[PROTOCOL]: Update this header on change, then check AGENTS.md
