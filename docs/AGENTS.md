# docs/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [SUMMARY.md](SUMMARY.md) 编排 mdBook 章节，[introduction.md](introduction.md) 是按任务导航的首页。新增正文须登记在目录中，目录地图 `AGENTS.md` 不收录。
- [diagrams/](diagrams/AGENTS.md) 保存与 Mermaid 原图对应的离线插图。

在仓库根目录运行 `mdbook build` 和 `python3 packaging/check-mdbook.py`。本地预览用 `mdbook serve`，安装方法见 [README](../README.md#documentation)。保留原有 Markdown 路径，书内使用相对链接，指向仓库源码的相对链接在生成 HTML 时转到 GitHub 主分支。

## 章节地图

- [auth.md](auth.md) 说明 1.18.6 站点协议和 CodeHub 站点凭据期限、工号与邮箱自动映射、独立项目成员与短期凭据、受限令牌身份、实例指纹、用户名或邮箱登录、保持登录与撤销、验证邮件补发与两步登录挑战失效、邮箱必填注册、账号邮箱改绑与 Git 作者关联、账户安全与会话期限、改密弹窗、随机头像、个人邮箱、系统邮箱设置弹窗与测试邮件、导入结果仅发站内收件箱、登录用户文档入口、个人 SSH 公钥、个人访问令牌创建与撤销、按类型和实例管理第三方凭证、初始管理员、个人导航、真实 Web 管理员门禁、资源文件存储、运维与令牌轮换接口、管理目录翻页、仓库管理与回收站、组织与项目管理操作和二次确认、账号邮箱、用户生命周期与统计审计、本人跨设备语言偏好、旧 Token 兼容。
- [plans/2026-12-30-008-feat-account-security-selfhost-plan.md](plans/2026-12-30-008-feat-account-security-selfhost-plan.md) 记录 1.15 至 1.17 的账号安全、代码协作和轻量自托管计划及当前实施状态。
- [plans/2026-12-31-009-feat-opengit-1-18-stability-plan.md](plans/2026-12-31-009-feat-opengit-1-18-stability-plan.md) 记录 1.18 稳定版的小版本推进、1.18.1 Protocol 契约、1.18.2 清理、1.18.3 性能基线与压力回归、1.18.4 交互与失败恢复、1.18.5 双库升级回滚、Linux 资源预算、正式放行和主线修复边界。
- [cli.md](cli.md) 说明 og 登录、终端操作与自动化用法。
- [projects.md](projects.md) 说明个人和组织项目入口与范围、看板筛选及操作、管理员编辑、关闭、重新打开与删除项目的权限、跨仓卡片与迭代。
- [relations.md](relations.md) 说明 Issue 富文本描述、附件位置、标签弹窗、可选里程碑、候选权限、多人指派、子任务、依赖与跨仓关联。
- [product.md](product.md) 定义使用者、能力分期与兼容范围。
- [architecture.md](architecture.md) 定义内嵌 Git 引擎、三个入口与 gRPC 边界、平台后台任务、测试邮件与异步投递、授权、资源文件存储归属与恢复约束。
- [compatibility.md](compatibility.md) 说明 Go SDK、管理员用户与仓库目录、资源文件存储、幂等回执类型、最新仓库事件查询、动态订阅与分类传输上限、订阅查询并发与请求限频、Fork 直接上游 ID、提交历史、作者邮箱关联和父提交差异、协议语义、兼容范围与限制。
- [protocol-matrix.md](protocol-matrix.md) 记录系统配置、资源文件存储、部署设置与运行快照、测试邮件、组织、项目、仓库和用户管理 RPC，以及 1.18.1 的 gRPC metadata、错误映射、分页、幂等、浏览器 SSE 连接与上游订阅限额、容量信号与恢复和 Rust、Go、CLI、Web 客户端兼容矩阵。
- [web-routes.md](web-routes.md) 规定个人、组织与仓库统一使用 GitHub 风格短地址，列出系统路径重名处理、仓库管理与同名仓库、系统配置中的资源文件存储分区、个人公开仓库的展示范围、组织设置中详情、通知与成员的独立地址、权限边界、合并请求与发布创建页、仓库导航顺序、独立 Git 标签页、发布标签编码及旧地址 404 回归要求。
- [policy.md](policy.md) 说明组织权限与团队继承、路径级读取限制、引用保护、部署密钥、CI 令牌轮换、签名、CODEOWNERS 和合并预览。
- [org.md](org.md) 说明组织概览、组织设置的共享导航、资料编辑、独立通知页、用户名检索、成员管理弹窗与保存反馈、实例管理员与组织所有者的操作范围、组织改名、历史 Git 地址和安全删除。
- [lfs.md](lfs.md) 说明 Git LFS 的客户端接入、权限、本地与 S3 存储和维护。
- [cluster-gitlab.md](cluster-gitlab.md) 记录 GitLab 导入、子模块指针、文件预览保护、逐仓浏览、大仓并发导入时的 Git 发布与进度读取实测，[预检抓取与并发对照](cluster-gitlab.md#大仓预检与抓取)、[同任务预检重试上线](cluster-gitlab.md#同任务预检重试上线)、[首次导入优化上线](cluster-gitlab.md#首次导入优化上线)和[Git 来源抓取优化上线](cluster-gitlab.md#git-来源抓取优化上线)。
- [cluster.md](cluster.md) 记录[个人主页贡献图上线](cluster.md#个人主页贡献图上线)、[附件对象存储上线](cluster.md#附件对象存储上线)、[仓库管理与账号邮箱上线](cluster.md#仓库管理与账号邮箱上线)、[Web 国际化修复上线](cluster.md#web-国际化修复上线)、[Wiki 与讨论区上线](cluster.md#wiki-与讨论区上线)、[部署配置上线](cluster.md#部署配置上线)、访问令牌与系统设置上线、管理功能与文档入口上线、系统配置与限流上线、1.18.6 同格式升级与正式域名验收、永久站点凭据轮换、站点托管与格式 36 生产迁移、1.18.5 生产升级、停写恢复与正式域名验收、默认集群、NodePort、本机反向代理、Tailscale 入口、1.14.1 Git LFS 网页下载与用量验收、个人主页与近期活动验收、1.12.1 同格式升级与导入镜像修复、格式 21/22 停写备份与恢复演练、个人设置与邮件通知、组织设置、升级前后的登录状态与撤销验证、CodeHub 只读接入隔离验收、管理员手册与 React Bits 动效、提交历史与差异验收、仓库设置分栏、协作与权限、双语字体、认证和 Admin 部署、数据保留、备份与清理边界，搜索格式 24 到 26 的隔离集群演练，另记仓库导入上线核对和公网限制。
- [deploy.md](deploy.md) 说明 1.18.6 正式包、格式 36 升级与回退、Docker Compose、资源目录挂载、Helm、Web 手册打包与登录访问、live/ready 探针、Ingress SSE 与隔离集群回读流程。
- [operations.md](operations.md) 说明容器构建、安装、部署覆盖的恢复边界、资源文件的便携备份和回收、在线备份拒绝与重试、恢复与密钥轮换。
- [validation.md](validation.md) 记录 1.18.6 正式放行与制品核验、1.18.5 正式放行、生产验收、双架构制品与独立主机恢复、1.18.4 双库 Web 交互与恢复、1.18.3 本地压力与恢复、账号密码、默认常驻集群与 Tailscale 验收、本地部署、真实 Web 基础与扩展验收、P0.5 探针、SSE 故障与一次性 kind 九项验收的环境、结果和未覆盖条件，最终事实以回读报告为准。
- [review.md](review.md) 记录 OpenGit 审查发现、修复位置与回归用例。
- [Web 前端计划](plans/2026-12-18-002-feat-opengit-web-frontend-plan.md)和[审查报告](plans/2026-12-18-002-feat-opengit-web-frontend-review.md)记录前端分期、接口契约、P0/P1 修订，以及权限矩阵、通知和仓库 SSE 恢复的实现进度与验收缺口。
- [plans/](plans/AGENTS.md) 把需求映射到交付依赖和验收场景，包含[真实协作工作流交付计划](plans/2026-12-20-004-feat-web-collaboration-workflows-plan.md)和[Web 双语与点阵字体实施计划](plans/2026-12-20-003-feat-web-i18n-pixel-fonts-plan.md)。
- [database.md](database.md) 说明两种存储模式、PostgreSQL 迁移时限、格式 21 至 36 升级、旧账号占位邮箱回填、通知邮箱重置、组织通知、个人主页资料、搜索索引、已下线片段清理、资源文件位置和卷密钥、备份和切换。
- [discovery.md](discovery.md) 说明跨仓搜索、SQLite 索引分批构建、按仓回退、签名游标、轻量符号搜索、保存查询、版本比较、发布说明与来源证明。
- [forum.md](forum.md) 说明 Web 讨论区的分类筛选、主题、引用回复和命令行采纳与关闭。
- [wiki.md](wiki.md) 说明 Web 目录和历史预览、修订、删除和恢复、检索与 Markdown 导出。
- [history.md](history.md) 说明第三方协作历史离线格式、导入和去重续传。
- [GitHub 和 GitLab 仓库导入计划](plans/2026-12-21-005-feat-github-gitlab-import-plan.md) 记录单仓导入、LFS 和协作历史的实现与验收边界。
- [imports.md](imports.md) 说明进度读取和本地连接排队、历史子模块指针的核验规则、GitHub.com、GitLab.com、自建 GitLab 和 GHES 的凭证、自建 GitLab 的 HTTP 与 HTTPS 地址及明文传输风险、Web 来源限制、[仓库列表重试与默认分支检测](imports.md#选择来源仓库)、迁入步骤、[GitLab 协作历史分页](imports.md#协作历史与编号)、[收件箱结果与重试](imports.md#查看导入结果)、平台导入队列、心跳与租约、[来源公告与 Git 抓取](imports.md#预检与确认)、预检目录树批量读取和[来源 LFS 并发下载](imports.md#引用与大文件范围)、[失败重试与增量抓取](imports.md#预检失败后重试)和名额回收、平台终态核对与无人值守恢复、导入镜像权限检查和运行配置。

- [mirrors.md](mirrors.md) 说明镜像预演、同步和批量导出。
- [webhooks.md](webhooks.md) 说明 Web 仓库订阅、服务端签名投递、实时出站例外、恢复及独立客户端重投。

- [reviews.md](reviews.md) 说明版本快照、审批与撤回、行内回复分页、超大版本续读和 Web 有界评论页。

- [upkeep.md](upkeep.md) 说明 Web 运维弹窗与操作范围、系统配置分区、[资源文件存储弹窗与读写测试](upkeep.md#资源文件存储)、部署例外与来源策略、监听及外部地址的重启和救援、邮箱入口、环境默认值、磁盘预留和引用保留期、维护计划、按仓巡检、自动回收、动态订阅与传输名额、查询并发和监控口径。
- [restore-repo.md](restore-repo.md) 说明单仓恢复限制、预演、附件与 LFS 恢复、自定义目录和 S3 副本回收和中断重试。

- [queue.md](queue.md) 说明合并队列查询、退避与人工重试。
- [concurrency.md](concurrency.md) 列出连接复用边界、PostgreSQL 按仓事务、导入进度鉴权与短查询排队、导入心跳、权限复核与锁等待排障步骤。
- [archive.md](archive.md) 说明定时加密归档、凭据范围、保留和恢复验证。
- [metrics.md](metrics.md) 说明 Prometheus 文本、OTLP 指标导出和 Core 订阅与传输合计占用及上限。
- [load.md](load.md) 记录 1.18.5 双库与浏览器长测、四份报告的离线校验、Linux 预算及 1.18.3 双数据库与 Web 性能基线、发布前检查、四仓检索和元数据负载基准、重启核对、未确认写入追查、大仓导入的[预检耗时](load.md#大仓预检耗时)、[首次导入对照](load.md#大仓首次导入)、[Git 来源抓取](load.md#git-来源抓取)、[预检重试](load.md#大仓预检重试)、Git 发布耗时与对象完整性、并发读取、Web 万行会话对照与大仓库传输。

[PROTOCOL]: Update this header on change, then check AGENTS.md
