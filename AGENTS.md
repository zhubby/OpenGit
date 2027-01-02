# OpenGit · gRPC 管理与原生 Git 代码托管

服务命令为 opengit。客户端命令为 og。协议服务为 opengit.v1.OpenGit。
正式版 [1.18.6](https://github.com/zhubby/OpenGit/releases/tag/v1.18.6)（`a46819b`）包含[在线备份并发修复](docs/operations.md#在线备份)、[PostgreSQL 迁移时限修复](docs/database.md#升级当前实例)与[格式 36 升级和回退指南](docs/deploy.md#1186-升级与回退)。见[候选检查](packaging/check-candidate.py)与[正式放行记录](docs/validation.md#2027-01-01--1186-正式放行)。单机部署用 SQLite，正式部署用 PostgreSQL。两者均使用独立的 OpenGit 数据格式。
og 使用 clap 4.6.10。示例见 [og 指南](docs/cli.md)。
项目使用 axum 0.8.9、axum-server 0.9.2 与 russh 0.66.2。
验证版本为 Rust 1.100.1、tonic 0.14.10、prost 0.14.6。
rusqlite 0.41.1 内置 SQLite 3.54.1。
服务端使用 git2 0.21.0 内置 libgit2 1.9.8。无需 Git 可执行文件。
客户端验证使用 Git 2.43.0 与 2.56.1，protoc 为 25.3。

## 项目地图

- [候选检查](packaging/check-candidate.py) 固定 264 个 RPC 与格式 36，核对离线包、协议和镜像。[双库升级](deploy/test-upgrade.py)、[Compose 回滚](deploy/test-compose-upgrade.py)、[账号验收](web/tests/security-live.spec.ts)和 [Linux 预算](tests/linux-budget.sh) 的证据见[验收记录](docs/validation.md)。[长测检查](tests/check-soak.py)汇总[持续负载](tests/soak.py)与[浏览器 SSE](web/scripts/integration-performance.mjs) 的四份报告。

- [src/](src/AGENTS.md) 装配服务、Webhook 后台投递、og 与 Git 适配器入口。
- [crates/](crates/AGENTS.md) 包含九个库。Git 仓库、对象存储与传输协议各自独立。
- [sdk/](sdk/AGENTS.md) 提供独立版本的 Go SDK，包含完整协议生成代码、连接管理和逐请求令牌。
- [proto/](proto/AGENTS.md) 按领域组织消息，统一定义 gRPC 管理接口与可选 Git 双向流，[仓库协议](proto/repository.proto)定义只读仓库摘要、Fork 直接上游 ID 和提交作者账号映射，`ListEvents` 支持用 `EventQuery.latest` 读取最新一页。
- [web/](web/AGENTS.md) 是独立的 Next.js 终端风格 Web BFF 与交互原型，页面保留 fixtures。[React Bits 动效](web/README.md#react-bits-动效)用于个人主页、仓库星标和标签切换。[仓库标题](web/components/repository.tsx)的前半段进入所有者详情页，后半段进入仓库概览。仓库概览以[Markdown README](web/components/repository-readme.tsx)为主，[侧栏](web/components/repository-overview-sidebar.tsx)展示仓库介绍、许可文件和最近发布，代码浏览和 README 代码块共用 [Shiki 服务端高亮](web/components/highlighted-code.tsx)。代码目录按文件名、最近提交和修改时间三列展示，窄屏按顺序堆叠并使用相对时间。代码页仅允许完整 UTF-8 文本进入编辑器，识别 Git LFS pointer，并通过 [LFS 下载接口](web/app/api/repos/%5Bowner%5D/%5Bname%5D/lfs/route.ts)按实际文件路径下载原文件，仓库设置通过 [LFS 用量卡片](web/components/lfs-usage.tsx)展示维护者可见的对象数量、已用容量和配额。代码页支持带 CSRF、分支创建、删除、重命名和临时大文件上传的在线编辑，代码页[克隆菜单](web/components/clone-dropdown.tsx)提供 HTTP(S) 和 SSH 地址复制与当前分支归档下载。[Git 归档](crates/git/src/read.rs)写入 ZIP 条目数与 UTF-8 文件名标记。点击标志返回[个人主页](web/app/(app)/page.tsx)，固定双栏按屏宽堆叠，[近期活动](web/components/home-activity.tsx)最多显示五条跨仓摘要。[贡献图](web/components/contribution-grid.tsx)以八档绿色展示最近 26 周的个人提交量，悬浮或轻触格子可查看对应时段和提交次数。[个人与组织](web/app/(app)/%5Bowner%5D/page.tsx)共用 `/{owner}`，[个人资料页](web/app/(app)/%5Bowner%5D/public-profile.tsx)逐行展示已加入且当前可见的组织图标和名称，按更新时间列出该用户名下的公开仓库。[组织概览](web/components/access/organization-overview.tsx)使用独立的[像素建筑图标](web/components/organization-icon.tsx)，保留只读成员摘要。[组织设置](web/components/access/organization-settings.tsx)下的组织详情、通知、成员和团队四个页面共用导航。[成员管理弹窗](web/components/access/organization-detail.tsx)支持跨页检索可添加的用户名、编辑成员和调整默认仓库角色。设置保存成功时由[统一通知](web/components/ui/notify.tsx)在顶部居中短暂提示。[仓库及子页面](web/app/(app)/%5Bowner%5D/%5Brepo%5D/)使用 `/{owner}/{repo}` 短地址，遵循 [GitHub 风格路由规范](docs/web-routes.md)。[顶栏搜索](web/components/command-bar.tsx)进入的[仓库列表](web/app/(app)/explore/)和账户菜单的[星标仓库](web/app/(app)/stars/)共用筛选与自定义排序，真实星标按账号保存。请求级中英双语、随机头像、邮件通知与系统邮箱、跨设备语言下拉选择与自动保存、独立账户安全页与[改密弹窗](web/components/account/change-password-dialog.tsx)、个人 SSH 公钥管理、异步 Fusion Pixel 字体、账号密码、真实 Admin 门禁、统计审计以及组织、仓库、项目与用户管理已落地，此前七套 57 项真实 TLS 及集群双语、Admin 与基础 P0 验收通过，P0.5 另验证真实慢读队列溢出、重新快照和恢复。此前新增建仓、Issue 全流程、MR/Review、组织权限与 Release 详情编辑、Issue 与评论附件上传下载，十二套 94 项真实 TLS、集群 13 组协作、6 组 Admin 与原 9 项 P0 已通过，P2-0/P2-1 个人资料协议、迁移、权限和资料页已在本地验证，Web canonical 路由规范已登记。部署与长时压力边界见对应版本记录。
- [双语界面](web/README.md#语言与字体)通过[词典校验](web/scripts/check-i18n.mjs)和[源码检查](web/scripts/check-i18n-source.mjs)核对 ICU、静态翻译键和硬编码文案。[浏览器回归](web/tests/i18n.spec.ts)覆盖中英文标题、表单失败提示与三种视口。
- [个人设置中的访问令牌](web/app/(app)/account/tokens/)提供双语列表和[创建与撤销弹窗](web/components/account/token-dialog.tsx)。新令牌仅在创建成功时显示一次，使用方法见[个人访问令牌](docs/auth.md#个人访问令牌)。
- [组织管理和项目管理](web/components/admin/directory.tsx)、[仓库管理](web/components/admin/repositories.tsx)与[用户管理](web/components/admin/users.tsx)共用紧凑列表和分页。用户列表仅向实例管理员提供账号邮箱。管理员可[新增、编辑或删除组织和项目，也可关闭和重开项目](web/components/admin/directory-actions.tsx)。[用户管理弹窗](web/components/admin/user-dialog.tsx)二次确认新增账号、分配角色、启停与删除。[用户管理服务](crates/core/src/admin_users.rs)保护资源归属并撤销凭据，详见[管理员访问](docs/auth.md#web-管理员访问)。
- [仓库管理弹窗](web/components/admin/repository-dialog.tsx)支持为用户或组织建仓、改名、修改描述与可见性、归档、移入回收站和恢复。[管理服务](crates/core/src/admin_repositories.rs)按版本核对变更，普通仓库读取仍受原有授权约束。
- [系统邮箱](web/components/admin/mail-settings-form.tsx)仅在「系统配置」中提供，点击「编辑 SMTP 设置」打开表单弹窗。实例管理员可使用已启用的保存配置[发送测试邮件](web/app/api/admin/mail/test/route.ts)。[SendTestEmail](crates/core/src/mail_delivery.rs) 在事务外发送一次，SMTP 接受后确认。操作方式见[邮件通知](docs/auth.md#邮件通知)。
- [资源文件存储](web/components/admin/object-storage-form.tsx)统一管理议题与评论附件、发布附件和 Git LFS 对象。管理员先选本地磁盘或对象存储，再填写服务器目录或 S3 配置。[Core](crates/core/src/object_storage.rs)保存前测试读写，按原位置读取已有文件，便携备份包含可独立读取的本地副本。详见[配置与切换](docs/upkeep.md#资源文件存储)。
- [Admin 运维](web/components/admin/operations.tsx)按当前语言展示索引、维护结果和本人平台任务。[操作弹窗](web/components/admin/operation-dialog.tsx)统一确认索引重建、备份、巡检或回收、服务令牌轮换、任务取消与重试，详见 [Web 运维](docs/upkeep.md#web-运维)。
- [Admin 系统配置](web/app/(app)/(p1)/admin/settings/)集中管理十六项运行参数、注册策略、系统邮箱、资源文件存储与部署配置，注册方式和连接安全共用[下拉菜单](web/components/ui/select.tsx)。[部署配置](web/components/admin/deployment-settings-form.tsx)支持实时调整 Webhook 例外和 Web 导入来源，保存重启后生效的端口、受管证书组和外部地址，展示脱敏状态。详见[重启与救援](docs/upkeep.md#部署配置)。[Core](crates/core/src/system_settings.rs)按版本保存，提交后更新[传输与订阅限额](crates/core/src/stream_limits.rs)，调低上限不打断在途操作。默认值和环境变量见[系统配置与限流](docs/upkeep.md#系统配置与限流)。
- [仓库事件订阅](web/lib/events/subscriptions.ts)在同一会话内按仓库、代次和进度共享，后台标签释放连接。每个 Web 进程默认支持 256 条浏览器连接、64 条上游订阅。每个 [Core](crates/core/src/activity.rs) 实例默认分别提供 64 个事件订阅名额和 96 个文件传输名额。已建立连接的内部权限复核不消耗账号请求额度，详见[续读与恢复](docs/protocol-matrix.md#sse-续读与恢复)和[浏览器回归](web/tests/sse-recovery-live.spec.ts)。
- [Web 请求与恢复](web/README.md#失败提示和结果核对)统一展示可复制的请求 ID、等待时间和授权状态。[只读回执](web/app/api/repos/%5Bowner%5D/%5Bname%5D/receipts/route.ts)核对 Issue、评论与 Release 的创建结果。[真实交互验收](web/tests/interaction-live.spec.ts)覆盖停服、会话失效、三种视口、中英双语与两种动效。双库验证结果见[验收记录](docs/validation.md)。
- [代码统计](web/app/(app)/%5Bowner%5D/%5Brepo%5D/stats/page.tsx)是仓库导航中的独立标签页，打开时读取默认分支的文件统计、近 90 天提交数及同期增删行趋势，概览不发起统计查询。
- [议题](docs/relations.md)支持富文本和 Markdown 编辑、可搜索的标签与指派人多选、可选里程碑和[标签管理弹窗](web/components/issues/label-manager.tsx)。[核心](crates/core/src/issues.rs)校验指派候选权限及标签写入条件，[真实回归](web/tests/issues-live.spec.ts)覆盖新建、编辑、格式回读、权限和窄屏操作。
- [提交历史与差异](web/README.md#提交历史与差异)从仓库概览、目录或文件页进入。[代码查询](crates/core/src/code.rs)核对仓库、提交可达性与路径权限。[Git 读取层](crates/git/src/read.rs)生成相对空树或直接父提交的有界补丁，[差异视图](web/components/commits/commit-diff.tsx)用 react-diff-view 展示统一及并排布局。协议细节见 [ReadCode](docs/compatibility.md#提交历史与差异)。
- [migrations.rs](crates/core/src/migrations.rs) 从 [SQLite](crates/core/src/schema.sql) 和 [PostgreSQL](crates/core/src/postgres.sql) 基线顺序升级，保留已发布脚本，新增迁移只追加。格式 21 增加[随机头像与邮件通知](crates/core/src/account_mail.sql)，格式 22 增加组织通知配置，格式 23 增加[个人主页资料与置顶仓库](crates/core/src/personal_profile.sql)，格式 24 增加[持久搜索索引](crates/core/src/search_index.sql)，格式 25 记录 Wiki 与历史片段索引约束，格式 26 增加[轻量代码符号索引](crates/core/src/search_index_symbols.sql)，格式 27 增加公开/私有仓库可见性，格式 28 增加组织像素头像与组织详情更新，格式 29 增加[账号邮箱](crates/core/src/account_emails.sql)并为既有个人账号回填随机占位地址，格式 30 至 32 依次增加注册策略、TOTP 和邮箱验证与密码找回，格式 33 增加 Issue 与评论附件元数据及分块对象登记，格式 34 的映射已下线，格式 35 清理已下线的片段表和索引类型，格式 36 引入 [CodeHub 站点用户映射](docs/auth.md#codehub-站点用户映射)、项目成员和按需换发。升级与恢复见[数据库指南](docs/database.md)。
- [tests/](tests/AGENTS.md) 验证真实进程和故障边界。
- [deploy/](deploy/AGENTS.md) 提供 Docker Compose 和 Kubernetes Helm 单实例部署，Web 独立 live/ready 探针与验收工具已落地。默认环境为 codehub-release 集群的 opengit 命名空间，通过 NodePort、本机反向代理与 Tailscale 访问，见 [集群指南](docs/cluster.md)、[GitLab 导入与文件预览修复](docs/cluster-gitlab.md)、[大仓预检与抓取](docs/cluster-gitlab.md#大仓预检与抓取)、[Git 来源抓取优化上线](docs/cluster-gitlab.md#git-来源抓取优化上线)、[首次导入优化上线](docs/cluster-gitlab.md#首次导入优化上线)、[同任务预检重试上线](docs/cluster-gitlab.md#同任务预检重试上线)、[大仓导入与进度读取](docs/cluster-gitlab.md#大仓导入与进度读取)、[个人主页贡献图上线](docs/cluster.md#个人主页贡献图上线)、[附件对象存储上线](docs/cluster.md#附件对象存储上线)、[仓库管理与账号邮箱上线](docs/cluster.md#仓库管理与账号邮箱上线)、[Web 国际化修复上线](docs/cluster.md#web-国际化修复上线)、[Wiki 与讨论区上线](docs/cluster.md#wiki-与讨论区上线)、[部署配置上线](docs/cluster.md#部署配置上线)、[访问令牌与系统设置上线](docs/cluster.md#访问令牌与系统设置上线)、[管理功能与文档入口上线](docs/cluster.md#管理功能与文档入口上线)、[系统配置与限流上线](docs/cluster.md#系统配置与限流上线)、[格式 36 生产迁移](docs/cluster.md#站点托管与格式-36-生产迁移)和 [1.18.6 生产验收](docs/cluster.md#1186-生产升级与验收)。
- [packaging/](packaging/AGENTS.md) 构建离线包和容器。
- [.github/](.github/AGENTS.md) 在 Linux AMD64 和 ARM64 上验证并发布构建产物。
- [docs/](docs/AGENTS.md) 由 [mdBook](book.toml) 生成[使用与运维指南](docs/introduction.md)，[目录](docs/SUMMARY.md) 收录使用说明、架构、运维、验收记录和历史计划。[theme/](theme/AGENTS.md) 提供中文搜索与阅读样式，[搜索入口](theme/head.hbs)保留脚本就绪前的首次点击，[文档验收](web/tests/admin-live.spec.ts)分别延迟加载脚本和索引。构建与校验见 [README](README.md#documentation)。所有已登录用户可从[头像菜单](web/components/global-top-bar.tsx)的「个人设置」下方打开[文档](web/app/docs/)。
- [README.md](README.md) 是源码与离线包共用的英文快速入门，包含居中的 [OpenGit 圆角提示符标志](web/public/brand/opengit-logo.png)、本机启动、首次激活与仓库克隆。令牌身份自查、实例指纹、用户名或邮箱登录、保持登录与撤销、邮箱必填注册、[账号邮箱](crates/core/src/account_email.rs)与 Git 作者关联、初始管理员与换密见[认证说明](docs/auth.md)。
- [合并请求](web/README.md#合并请求)与[发布](web/README.md#发布)使用独立创建页，与议题共用[富文本编辑器](web/components/rich-text/editor.tsx)。合并请求可选择当前仓库或直接 Fork 的源分支及目标仓库分支。[评审历史](docs/reviews.md)说明跨仓版本、批准决定、撤回标记与行内回复。[收件箱](web/components/notification-list.tsx)按工作项类型跳转到议题或合并请求。创建发布时可选择分支并按标题生成标签名，或沿用已有 Git 标签。
- [Git 标签页](web/app/(app)/%5Bowner%5D/%5Brepo%5D/tags/page.tsx)位于仓库导航的「发布」与「代码统计」之间。有仓库读取权限的用户可查看标签，未归档仓库的维护者和仓库管理员还可[管理标签](web/components/repository-tags.tsx)。
- [仓库设置](web/README.md#仓库设置)说明常规、访问权限、安全和 Webhooks 的分栏导航与角色边界。仓库详情通过「仓库设置 → 访问权限」查看授权和保护规则，正式地址见[路由规范](docs/web-routes.md)。[镜像和导出](docs/mirrors.md)、[Webhook 自动投递与客户端重投](docs/webhooks.md)与[保护策略](docs/policy.md)说明私有托管和集成。
- [GitHub 和 GitLab 仓库导入计划](docs/plans/2026-12-21-005-feat-github-gitlab-import-plan.md) 记录 P0 至 P2。[导入指南](docs/imports.md)说明 GitHub.com、GitLab.com、自建 GitLab 和 GHES 的分类型个人凭证、自建 GitLab 的 HTTP 与 HTTPS 来源、[选仓与列表重试](docs/imports.md#选择来源仓库)、[预检确认与任务恢复](web/components/imports/import-task.tsx)、全局排队与自动恢复、独立导入进程、[按前缀获取来源公告](crates/cli/src/import_refs.rs)、[同任务预检重试时增量抓取](crates/cli/src/import_retry.rs)、[批量读取历史目录树](crates/cli/src/import_tree.rs)、[并发下载来源 LFS 对象](crates/cli/src/import_lfs.rs)、历史子模块指针与 Git/LFS 核验和[协作历史续传](docs/imports.md#协作历史与编号)，支持 GitLab 仅通过 Link 标明的下一页。导入页只列出进行中和待确认的任务。[导入结果](docs/imports.md#查看导入结果)随任务状态写入发起人的[站内收件箱](web/components/notification-list.tsx)，支持打开仓库、重试和核验。
- [个人与组织项目](docs/projects.md#从详情页进入项目)从本人资料与组织概览进入，[项目列表](web/app/(app)/(p1)/projects/page.tsx)按所有者和开放状态读取，[看板](web/components/projects/project-board.tsx)可跨仓筛选、添加和移动卡片，点击打开对应的议题或合并请求。详见[真实回归](web/tests/projects-live.spec.ts)。
- [项目看板](docs/projects.md) 和[代码检索](docs/discovery.md) 说明跨仓规划、迭代、符号检索、签名游标、保存查询和持久索引管理。P0 至 P4、四仓基准与隔离集群验收见[搜索重构实施计划](docs/plans/2026-12-24-007-feat-search-refactor-plan.md)。
- [讨论区](docs/forum.md)与 [Wiki](docs/wiki.md)共用[双语仓库界面](web/components/knowledge/)。[主题](web/components/knowledge/forum-topic-page.tsx)支持引用回复和行内编辑，[Wiki 详情](web/components/knowledge/wiki-detail-page.tsx)支持 Markdown 预览、历史查阅和恢复，见[真实读写验收](web/tests/knowledge-live.spec.ts)。数据迁入见[历史导入](docs/history.md)。
- [在线备份](docs/operations.md)、[单仓恢复](docs/restore-repo.md)与[巡检和监控](docs/upkeep.md)说明运行维护和恢复边界。
- [平台后台任务](docs/architecture.md#平台后台任务)统一以 Rust 核心的 Apalis 调度器为执行入口，覆盖合并、Webhook、邮件投递、定时维护和仓库导入。Web 负责权限校验、任务视图、提交请求和受控第三方导入适配，Rust 任务表统一负责全局 claim、租约、恢复、退避和 fencing。[Web 导入调度器](web/lib/imports/scheduler.ts)按入队 ID 核对平台终态与取消请求，回收过期快照和本地失效租约。
- [合并队列](docs/queue.md)和[按仓写入](docs/concurrency.md)说明调度、重试、导入进度的只读鉴权、短查询排队、心跳的独立事务和 Git 推送的路径权限检查。
- [加密归档](docs/archive.md)、[指标导出](docs/metrics.md)和[负载测试](docs/load.md)说明可选运维工具与验证流程。[双数据库基线](tests/performance.py)和 [Web 基线](web/scripts/integration-performance.mjs)记录分位数与回收结果，[大仓导入压测](web/scripts/integration-import-performance.mjs)记录[预检耗时](docs/load.md#大仓预检耗时)和 [Git 发布耗时](docs/load.md#git-发布耗时)，核对并发进度读取、分支与对象完整性，可用万行会话表对照[会话清理开销](docs/load.md#对照-web-会话表规模)。[Git 来源抓取对照](tests/import-fetch.py)测量[引用公告、抓取和完整预检耗时](docs/load.md#git-来源抓取)。[导入对照脚本](tests/import-retry.py)验证[首次预检的 LFS 并发与故障清理](docs/load.md#大仓首次导入)和[重试耗时与传输量](docs/load.md#大仓预检重试)。CI 另检查元数据短压和重启完整性。
- [发布审查](docs/review.md) 记录版本风险、修复位置与回归测试。
- [Cargo.toml](Cargo.toml) 定义构建依赖。Cargo.lock 固定解析结果。
- [1.18.1 Protocol 契约与兼容矩阵](docs/protocol-matrix.md)说明请求标识、错误、能力、分页、幂等和 SSE 续读。[描述符检查](crates/proto/src/compatibility.rs)核对 1.17 基线，[双版本脚本](tests/protocol-compat.sh)验证两代客户端与服务互通。[操作回执](crates/core/src/receipts.rs)统一重放和查询的权限复核。
- [build.rs](crates/proto/build.rs) 从协议生成服务端与客户端，兼容旧评审记录。[RPC 路由](crates/core/src/rpc.rs)按响应签名生成幂等回执类型。
- 从[产品规划](docs/product.md)进入，按[实施计划](docs/plans/2026-12-15-001-feat-opengit-code-hosting-plan.md)核对交付。真实协作工作流见[交付计划](docs/plans/2026-12-20-004-feat-web-collaboration-workflows-plan.md)。Web 双语、个人语言偏好与异步点阵字体见[实施计划](docs/plans/2026-12-20-003-feat-web-i18n-pixel-fonts-plan.md)。

## 维护约定

- 区分规划和已实现能力。只登记已落地的目录。
- 变更前先读当前目录的地图和目标文件头。
- 业务文件头用中文说明 INPUT、OUTPUT、POS 和 PROTOCOL。
- 改动后依次核对文件头、目录地图和项目地图。
- 单文件以 800 行为上限。按职责拆分过长文件。

[PROTOCOL]: Update this header on change, then check AGENTS.md
