# web/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [README.md](README.md) 说明原型、真实 BFF、四身份双仓库扩展验收入口和未覆盖边界。
- [app/](app/) 是 Next.js App Router 入口，含全局样式、错误页与 404。`(auth)` 提供登录和激活指引，`(app)` 提供工作区、仓库、代码、Issue 和通知页面。
- [components/](components/) 包含终端外壳、搜索、仓库导航、活动回放和源码预览。[demo-state.tsx](components/demo-state.tsx) 共享 fixture 偏好或真实通知轮询、持久化已读与完整未读摘要。[repository-events.tsx](components/repository-events.tsx) 是仓库 layout 唯一的 SSE provider，负责确认游标、自动重连、重新快照、撤权清理和容量降级轮询。
- [components/ui/](components/ui/) 存放按终端主题适配的 shadcn/ui 基础组件。
- [lib/](lib/) 保存静态样例、按类型划分的 Issue 查询、分支和目录树查询、服务端 BFF/gRPC 适配器以及会话绑定的 SQLite 事件游标。[events-client.ts](lib/events-client.ts) 校验浏览器 SSE 帧和公开事件，[notifications.ts](lib/notifications.ts) 统一通知映射及递增 int64 分页校验。
- [public/](public/) 提供首页和登录页使用的像素插图。
- [scripts/test-integration.mjs](scripts/test-integration.mjs) 创建隔离 TLS OpenGit、四种身份、两个私有仓库、55 条通知与 3600 秒个人令牌，运行四套真实验收并清理自身资源。[integration-control.mjs](scripts/integration-control.mjs) 仅为 runner 自有进程和临时 SQLite 提供回环随机路径控制，注入断流、重启、游标丢失或过期及授权变化，不进入产品路由或已有实例。
- [tests/](tests/) 包含桌面与触控视口的 Playwright 回归。[integration.spec.ts](tests/integration.spec.ts) 提供基础九项，[permissions-live.spec.ts](tests/permissions-live.spec.ts) 提供七项角色与撤权矩阵，[notifications-live.spec.ts](tests/notifications-live.spec.ts) 提供五项分页、已读、来源与轮询场景，[sse-recovery-live.spec.ts](tests/sse-recovery-live.spec.ts) 提供十三项重放、重启、游标、页面恢复与容量场景。[helpers/](tests/helpers/) 以浏览器 fetch 消费真实 SSE。[events-client.spec.ts](tests/events-client.spec.ts) 验证分块 UTF-8、int64 精度和通知分页边界。完整隔离 runner 要求当前 34 项零跳过、零 unexpected、零 flaky，本轮两次均全部通过。[preview/](preview/) 保存两种视口的原型截图。

页面仍保留 fixture 模式用于本地原型回归，未配置上游时跳过 live 套件属于预期。完整真实验收使用 `npm run test:integration:local`，不能用缺少身份或控制入口时的跳过结果替代。Node.js Route Handler 保持显式 BFF/gRPC 边界和仓库范围 SSE，当前角色矩阵不包含完整 triage、maintain 或组织继承，生产部署与压力验收仍有缺口。实现与验收遵守 [Web 实施计划](../docs/plans/2026-12-18-002-feat-opengit-web-frontend-plan.md)。

[PROTOCOL]: Update this header on change, then check AGENTS.md
