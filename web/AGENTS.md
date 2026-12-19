# web/
> L2 | Parent: [../AGENTS.md](../AGENTS.md)

- [README.md](README.md) 说明如何启动原型、体验页面和运行测试。
- [app/](app/) 是 Next.js App Router 入口，含全局样式、错误页与 404。`(auth)` 提供登录和激活指引，`(app)` 提供工作区、仓库、代码、Issue 和通知页面。
- [components/](components/) 包含终端外壳、搜索、仓库导航、活动回放和源码预览。[demo-state.tsx](components/demo-state.tsx) 在工作区内共享收藏、关注和已读状态。
- [components/ui/](components/ui/) 存放按终端主题适配的 shadcn/ui 基础组件。
- [lib/](lib/) 保存静态样例、按类型划分的 Issue 查询、分支和目录树查询、服务端 BFF/gRPC 适配器以及会话绑定的 SQLite 事件游标。
- [public/](public/) 提供首页和登录页使用的像素插图。
- [scripts/test-integration.mjs](scripts/test-integration.mjs) 创建隔离 TLS OpenGit、临时个人令牌与测试仓库，运行真实 P0 验收并清理自身资源。
- [tests/](tests/) 包含桌面与触控视口的 Playwright 回归测试。[integration.spec.ts](tests/integration.spec.ts) 在真实 OpenGit 上以九项测试验证会话、代码、归档、评论、SSE 及退出，完整验收要求显式允许在隔离仓库写入。[preview/](preview/) 保存两种视口的原型截图。

页面仍保留 fixture 模式用于本地原型回归。Node.js Route Handler 已包含显式 BFF/gRPC 边界和仓库范围 SSE，真实 OpenGit 集成必须通过配置和集成测试验证。实现与验收遵守 [Web 实施计划](../docs/plans/2026-12-18-002-feat-opengit-web-frontend-plan.md)。

[PROTOCOL]: Update this header on change, then check AGENTS.md
