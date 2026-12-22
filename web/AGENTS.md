# web/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [app/account/credentials/](app/account/credentials/) 和 [app/api/account/credentials/](app/api/account/credentials/) 提供个人第三方 Token 的新增、替换和删除，凭证密文按用户和实例绑定。
- [app/(app)/repos/import/](app/(app)/repos/import/)、[components/imports/](components/imports/) 和 [app/api/imports/](app/api/imports/) 提供双语预检、确认、取消、核验和重试。远端[新建仓库页](app/(app)/repos/new/)提供醒目的第三方仓库导入入口。[lib/imports/](lib/imports/) 管理持久任务租约、进程级 [task-pool.ts](lib/imports/task-pool.ts) FIFO 调度、Rust 本地导入进程、Octokit 和 GitBeaker 历史分页和映射回读。页面按任务独立轮询，不因单项长任务锁住整个表单。
- [components/reviews/historical-merge.tsx](components/reviews/historical-merge.tsx) 分页显示迁入的评审和评论，历史 MR 保持只读。[tests/import-storage.spec.ts](tests/import-storage.spec.ts) 验证凭证隔离、幂等确认、取消和恢复。[tests/task-pool.spec.ts](tests/task-pool.spec.ts) 验证有界并发、FIFO、重复入队和排队取消。
- [README.md](README.md) 说明原型、真实 BFF、四身份双仓库扩展验收入口和未覆盖边界。
- [i18n/](i18n/) 提供请求级语言、浏览器协商、受控表单错误与领域词典装配，`messages/en/` 和 `messages/zh-CN/` 提供同键 ICU 消息，根布局统一首屏语言与客户端上下文。
- [components/account/settings-dashboard.tsx](components/account/settings-dashboard.tsx) 为[个人设置概览](app/(auth)/account/preferences/)、[账户安全](app/(auth)/account/security/)、[个人 SSH 密钥](app/(auth)/account/ssh-keys/)和[第三方凭证管理](app/account/credentials/)提供账号信息与响应式导航。概览支持展开改密、查看会话期限和退出登录。
- [components/account/ssh-key-manager.tsx](components/account/ssh-key-manager.tsx) 提供个人 Ed25519 公钥登记、指纹与使用状态、到期时间管理和确认删除。[SSH 密钥 BFF](app/api/account/ssh-keys/) 使用[共享输入校验](lib/account/ssh-key-validation.ts)与[本人密钥摘要](lib/account/ssh-keys.ts)，不展示公钥正文。[tests/ssh-key-projection.spec.ts](tests/ssh-key-projection.spec.ts) 验证脱敏及 CLI 时间上限。[tests/ssh-keys-live.spec.ts](tests/ssh-keys-live.spec.ts) 验证真实 Git SSH、失效与恢复、账号隔离及双语三视口。
- [components/account/language-form.tsx](components/account/language-form.tsx) 提供本人 auto/en/zh-CN 设置与失败重试，[app/api/account/preferences/](app/api/account/preferences/) 使用固定本人 RPC，真实账号跨设备持久化，演示单独使用 Cookie。
- [app/fonts.css](app/fonts.css) 自托管 Fusion Pixel 12px 比例与等宽分片，使用 swap 和系统回退。[scripts/build-fonts.py](scripts/build-fonts.py) 由固定工具生成完整 Unicode 资产及许可清单，普通构建不联网下载字体。[components/localized-data.tsx](components/localized-data.tsx) 仅在展示层翻译结构化活动和 UTC 时间。
- [tests/i18n.spec.ts](tests/i18n.spec.ts) 覆盖全部页面双语首屏、metadata 和三视口，[tests/i18n-resolve.spec.ts](tests/i18n-resolve.spec.ts) 验证协商边界，[tests/i18n-messages.spec.ts](tests/i18n-messages.spec.ts) 对词典检查器做反例回归，[tests/preferences-live.spec.ts](tests/preferences-live.spec.ts) 在真实 TLS 环境验证七项个人设置、导航、小屏改密与退出、隔离、故障与重启用例。
- [playwright.fonts.config.ts](playwright.fonts.config.ts) 独立运行 Chromium/Firefox/WebKit 及小屏 DPR 专项，[tests/fonts.spec.ts](tests/fonts.spec.ts) 验证延迟回退、失败可操作、真实选字、等宽、选区、布局缩放，以及冷缓存和受控延迟换字的 CLS。[tests/fonts-native-zoom.spec.ts](tests/fonts-native-zoom.spec.ts) 验证 Chromium 原生页面缩放，Firefox/WebKit 原生 zoom 与系统剪贴板另列验收边界。
- [app/](app/) 是 Next.js App Router 入口，含全局样式、错误页与 404。`(auth)` 提供账号密码及 Token 登录、普通注册、账户改密和激活指引，`(app)` 提供工作区、仓库、代码、Issue、通知和真实 Admin 页面，`(app)/(p1)/orgs/new/` 提供独立组织创建入口。
- [instrumentation-client.ts](instrumentation-client.ts) 和 [components/navigation-progress.tsx](components/navigation-progress.tsx) 为站内路由和整页跳转提供顶部加载光带。[tests/navigation-progress.spec.ts](tests/navigation-progress.spec.ts) 验证慢请求、连续跳转、切换分支和减少动态效果。
- [components/workspace-banner.tsx](components/workspace-banner.tsx) 在远端模式按真实登录账号显示欢迎信息，保留 fixture 账户。
- [components/workspace-stats.tsx](components/workspace-stats.tsx) 和 [components/workspace-merge-requests.tsx](components/workspace-merge-requests.tsx) 提供工作区活动统计网格与打开的 MR 卡片。
- [components/terminal.tsx](components/terminal.tsx) 提供工作区顶栏和主导航。新增与账户菜单共用关闭逻辑，在菜单外按下、焦点移到外部或按 Escape 时收起。[tests/header-menu.spec.ts](tests/header-menu.spec.ts) 验证 WebKit 桌面和触屏下的实际跳转、窄屏布局与键盘操作。右上角铃铛显示共享未读计数并链接收件箱。远端模式下仅实例管理员可见 Admin 入口。[components/admin/navigation.tsx](components/admin/navigation.tsx) 在健康状态和审计日志之间整页跳转，重新校验权限。
- [components/auth-method-tabs.tsx](components/auth-method-tabs.tsx) 将密码和个人令牌登录切换为单选标签页。
- [components/password-form.tsx](components/password-form.tsx) 提供登录、注册、确认密码与改密交互，个人令牌入口保留。
- [lib/auth/credentials.ts](lib/auth/credentials.ts) 校验认证请求并轮换加密会话，`app/api/auth/` 提供显式登录、注册和改密 BFF。
- [lib/admin/](lib/admin/) 共用实时 Profile 管理员门禁和固定 Stats/GetMonitoring/Audit 投影，页面与 BFF 各自重新验证身份，计数与审计游标保持字符串，不回退样例。
- [components/admin/](components/admin/) 展示真实健康及审计游标分页，保留独立 fixture 预览。
- [tests/admin-live.spec.ts](tests/admin-live.spec.ts) 覆盖八项真实管理权限、数据、脱敏、三视口和旧会话撤权恢复，[admin-projection.spec.ts](tests/admin-projection.spec.ts) 回归大整数投影和显示。
- [tests/auth-live.spec.ts](tests/auth-live.spec.ts) 通过临时真实 TLS 实例验证默认管理员、普通注册、改密撤权与 CSRF。
- [components/](components/) 包含终端外壳、搜索、仓库导航、活动回放和源码预览。[repository.tsx](components/repository.tsx) 的窄屏操作栏保留完整按钮文案，并在系统回退与 Fusion 字体间保持稳定行数。[demo-state.tsx](components/demo-state.tsx) 共享 fixture 偏好或真实通知轮询、持久化已读与完整未读摘要。[repository-events.tsx](components/repository-events.tsx) 是仓库 layout 唯一的 SSE provider，负责确认游标、自动重连、重新快照、撤权清理和容量降级轮询。
- [components/code-search.tsx](components/code-search.tsx) 与 [app/(app)/search/](app/(app)/search/) 提供跨可见仓库的代码搜索、仓库/引用/路径筛选、片段高亮、分页续读和源码行链接。顶部 [command-bar.tsx](components/command-bar.tsx) 保留导航搜索并提供代码搜索入口。
- [code-ref-selector.tsx](components/code-ref-selector.tsx) 为代码浏览页提供可键盘操作的分支下拉选择器，处理当前项标记、路径保留、外部点击和 Esc 收起。
- [components/ui/](components/ui/) 存放按终端主题适配的 shadcn/ui 基础组件。
- [lib/](lib/) 保存静态样例、按类型划分的 Issue 查询、分支和目录树查询、服务端 BFF/gRPC 适配器以及会话绑定的 SQLite 事件游标。会话与游标连接均在完整初始化成功后缓存，冷启动锁失败允许重试。[events-client.ts](lib/events-client.ts) 校验浏览器 SSE 帧和公开事件，[notifications.ts](lib/notifications.ts) 统一通知映射及递增 int64 分页校验。
- [app/api/search/route.ts](app/api/search/route.ts) 将 `SearchCode` 限定为查询、仓库、引用、路径和分页参数，返回脱敏命中与 `truncated`/`incomplete` 状态。fixture 模式使用相同的字面量逐行语义，remote 模式通过固定 BFF RPC 调用上游。
- [public/](public/) 提供首页和登录页使用的像素插图。[public/brand/](public/brand/) 保存 OpenGit logo 的 SVG 主文件与透明 PNG 导出。
- [app/api/live/](app/api/live/) 提供只检查进程的启动与存活探针，[app/api/ready/](app/api/ready/) 检查会话密钥、SQLite 完整性与写事务、OpenGit TLS 健康和可选兼容版本。[scripts/test-probes.mjs](scripts/test-probes.mjs) 回归配置、CA、损坏数据库、热写锁和冷初始化锁释放恢复九类故障。一次性 kind 集群已通过运行身份、只读根目录、PVC、Pod 恢复、SSE、上游故障及同镜像配置回滚九项检查。
- [scripts/test-i18n-cluster.mjs](scripts/test-i18n-cluster.mjs) 在显式 HTTPS 入口验收真实账号双语、跨上下文偏好和字体回退，仅创建两个临时普通账号，完成后禁用并核对失效。
- [scripts/test-admin-cluster.mjs](scripts/test-admin-cluster.mjs) 在显式授权入口验证真实 Admin、升级前会话与三视口，只创建并最终禁用自己的临时普通账号，审计翻页等待新游标内容，不注入常驻故障。
- [scripts/test-integration.mjs](scripts/test-integration.mjs) 创建隔离 TLS OpenGit、四种身份、两个私有仓库、55 条通知与 3600 秒个人令牌，运行十三套真实验收并清理自身资源。[integration-control.mjs](scripts/integration-control.mjs) 仅为 runner 自有进程和临时 SQLite 提供回环随机路径控制，注入断流、重启、实际 OpenGit epoch 轮换、未来会话 deadline、大事件 ID、游标丢失或过期及授权变化，不进入产品路由或已有实例。[integration-streams.mjs](scripts/integration-streams.mjs) 占满并释放隔离 OpenGit 的八条真实共享流。[integration-slow-consumer.mjs](scripts/integration-slow-consumer.mjs) 通过 `test:integration:p05` 可选启用独立第三仓库的真实暂停 TCP 读取、队列溢出与重新快照验收。
- [components/repository-form.tsx](components/repository-form.tsx) 提供真实个人或组织建仓、带版本基础设置，[lib/api/validation.ts](lib/api/validation.ts) 和 [browser-write.ts](lib/api/browser-write.ts) 统一严格输入与同源写入。远端仓库及 Issue 持续追页，工作区跨仓请求有界并发。
- [components/webhooks/](components/webhooks/) 在远端仓库设置页提供管理员专属的订阅创建、编辑、启停、确认删除与最近投递记录刷新。[lib/webhooks/](lib/webhooks/) 和 [Webhook BFF](app/api/repos/%5Bowner%5D/%5Bname%5D/webhooks/route.ts) 校验事件、地址、签名密钥及版本，仅返回脱敏订阅和投递状态。出站地址策略和管理员权限由 OpenGit 服务核验。[repositories-live.spec.ts](tests/repositories-live.spec.ts) 在真实 TLS 实例上核验中文小屏、权限、密钥不回显、真实 Git 推送、HTTPS 签名和状态刷新。
- [components/issues/](components/issues/) 提供真实 Issue 新建、编辑、状态、标签里程碑和多人指派；[lib/issues/comments.ts](lib/issues/comments.ts) 与固定评论分页 BFF 提供首屏、最新快照及明确续页，SSE 保留草稿，时间线满 200 条提示缺口。
- [lib/reviews-live/](lib/reviews-live/) 与 [components/reviews/live-merge-detail.tsx](components/reviews/live-merge-detail.tsx) 提供真实 MR 创建、私有 Fork、版本 diff、精确提交评审、讨论分页、合并预览和保护合并，不回退样例。
- [lib/access/](lib/access/) 与 [components/access/](components/access/) 提供组织成员、团队继承、默认角色、仓库协作者及引用规则，每次由上游执行当前权限。
- [lib/releases-live/](lib/releases-live/) 提供真实 Release 列表、详情、草稿门禁、创建编辑发布和上限 1 GiB 的有界流式附件上传/校验下载，末块在长度、摘要和正常结束均确认后交付。
- [scripts/test-workflows-cluster.mjs](scripts/test-workflows-cluster.mjs) 在显式 HTTPS 入口验收本批真实协作、双语三视口和旧会话，只操作自建普通账号及资源并回读清理，连续写入等待当前页面更新。
- [tests/](tests/) 包含桌面与触控视口的 Playwright 回归。[integration.spec.ts](tests/integration.spec.ts) 提供基础九项，[permissions-live.spec.ts](tests/permissions-live.spec.ts) 提供七项角色与撤权矩阵，[notifications-live.spec.ts](tests/notifications-live.spec.ts) 提供五项分页、已读、来源与轮询场景，可见性事件在真实客户端输入交互确认后触发，[sse-recovery-live.spec.ts](tests/sse-recovery-live.spec.ts) 提供十七项重放、重启、实际代次轮换、游标、页面恢复、八流容量、绝对会话到期和真实 int64 场景。[helpers/](tests/helpers/) 以浏览器 fetch 消费真实 SSE。[events-client.spec.ts](tests/events-client.spec.ts) 验证分块 UTF-8、int64 精度、队列项数/字节上限和通知分页边界，[cursor-store.spec.ts](tests/cursor-store.spec.ts) 验证真实冷启动写锁失败后的初始化恢复。完整隔离 runner 先验收 [Git、LFS 与历史恢复](scripts/integration-imports.mjs)，再要求至少 101 项零跳过、零 unexpected、零 flaky，账号密码、Admin 及个人语言偏好与既有四套在完整临时实例中验证，P0.5 独立慢读项另验。[preview/](preview/) 保存两种视口的原型截图。

页面仍保留 fixture 模式用于本地原型回归，未配置上游时跳过 live 套件属于预期。完整真实验收使用 `npm run test:integration:local`，不能用缺少身份或控制入口时的跳过结果替代。Node.js Route Handler 保持显式 BFF/gRPC 边界和仓库范围 SSE，新增权限工作流覆盖 triage、maintain、组织默认角色和团队继承。常驻集群本批已通过 13 组协作与双语三视口、6 组 Admin、原 P0 九项及数据和资源保留回读，此前另有 Pod 恢复及 Git 鉴权验收。对应版本结果及跨设备访问、长时压力等缺口见[集群指南](../docs/cluster.md)。本批范围与验收要求见[协作工作流计划](../docs/plans/2026-12-20-004-feat-web-collaboration-workflows-plan.md)，原有分期见 [Web 实施计划](../docs/plans/2026-12-18-002-feat-opengit-web-frontend-plan.md)。

[PROTOCOL]: Update this header on change, then check AGENTS.md
