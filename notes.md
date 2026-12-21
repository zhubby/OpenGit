# Notes: OpenGit Web 前端规划

## Sources

### Repository product and architecture
- `docs/product.md`
  - 当前产品为轻量私有代码托管，既有范围以 M2 团队版为 1.0 交付线。
  - 五条端到端流程覆盖安装激活、组织权限、Issue/MR 评审、CI 检查、Release、通知和恢复。
  - 当前边界写明无界面，管理接口仅用 gRPC，首版不要求网关。前端立项需要更新这一边界。
- `docs/architecture.md`
  - OpenGit 是一个 Rust 模块化单体，gRPC 是管理资源边界。
  - HTTP 层当前用于 Git Smart HTTP 和 LFS。远程 gRPC 要求 TLS。
  - 业务事件和状态在同一事务写入。事件按 ID 至少一次投递，消费者按 ID 去重。游标过期时需要重新取快照。
- `proto/opengit.proto`
  - `OpenGit` 包含身份、组织、仓库、代码、Issue、MR、Review、Release、通知、管理和流式传输 RPC。
  - `Subscribe(EventQuery) returns (stream Event)` 已存在。
  - `EventQuery` 通过 `repo`、`after`、`limit`、`epoch` 续读。epoch 变化时服务端可返回 `OUT_OF_RANGE`。
- `crates/core/src/activity.rs`
  - Subscribe 是长期占用的服务端流，与 Git、归档、附件和 LFS 共享流量配额。
  - 当前应用实例默认只有 8 个流名额，前端必须集中复用连接。
- `crates/proto/build.rs`
  - 生成的 Protobuf Rust 类型已经派生 serde，可供 BFF 映射 JSON。
- `crates/http/src/lib.rs`
  - 目前没有浏览器 JSON API 或 SSE。

### Agent review findings
- 当前没有 `web/`、React、Next.js、Tailwind 或 shadcn 实现。
- P0 覆盖会话、仓库、代码、归档、Issue 和通知。MR、Release、管理员和组织权限归入 P1 只读功能。
- BFF 应隐藏 gRPC 地址和 Bearer token，映射稳定 JSON 错误，不把内部错误详情直接返回浏览器。

### Current library documentation checked
- Next.js Context7 `/vercel/next.js`
  - App Router Route Handler 可以返回 Web `ReadableStream`，适合 SSE。
  - 长流应监听 `request.signal`，并在 `ReadableStream.cancel()` 时停止生产者。
  - SSE Route Handler 应固定 Node runtime，并声明动态渲染，避免被静态化。
  - 参考地址 https://github.com/vercel/next.js/blob/canary/test/e2e/app-dir/head-stream-cancel/app/stream/route.ts
- ts-rs Context7 `/aleph-alpha/ts-rs`
  - `#[derive(TS)]` 和 `#[ts(export)]` 可在测试阶段输出 TypeScript 声明。
  - 适合导出 Rust 专属 DTO。不能替代现有 proto 领域契约，避免产生两套真源。
  - 参考地址 https://github.com/aleph-alpha/ts-rs
- shadcn/ui Context7 `/shadcn-ui/ui`
  - 推荐使用 CSS 变量表达语义化主题 token。
  - shadcn 组件以源码形式进入项目，可以在不改变交互语义的前提下覆盖视觉主题。
  - 参考地址 https://ui.shadcn.com/docs/theming

## Synthesized Findings

### Recommended boundary
- `web/` 是独立 Next 应用。
- `web/app/api/**` 是同源 BFF Route Handler，负责认证、gRPC metadata、错误映射和 SSE。
- `web/lib/opengit/**` 只在服务端运行，封装生成的 gRPC 客户端。
- 浏览器只消费 JSON、二进制下载和 `text/event-stream`，不直接依赖 tonic、protobuf wire 或服务端地址。

### Contract policy
- `proto/opengit.proto` 保持领域请求、响应、状态码和流式消息的权威来源。
- TypeScript 领域类型和客户端从 proto 生成并在 CI 检查漂移。
- BFF 只定义稳定 HTTP envelope、分页元数据和错误模型。
- SSE envelope 由 Next BFF 定义。ts-rs 仅适用于今后由 Rust 单独定义的 DTO，输出目录纳入生成检查。
- 所有写 RPC 在前端 wrapper 中显式标注幂等性支持。未支持幂等键的 mutation 不得自动重试。

### SSE policy
- P0 通过 `/api/repos/:owner/:name/events` 建立仓库范围连接，并用对应的 `events/history` 调用 `ListEvents` 做首次快照和恢复。BFF 派生 nextAfter 并用 BigInt 处理事件 ID。在同一仓库 layout 内复用，首页和通知使用轮询。
- 首次从 `after=0` 和空 epoch 分页读取历史，再由 fetch 读取 SSE。`Last-Event-ID` 只报告最后已处理的事件。SQLite 游标绑定 session、登录名、稳定仓库 ID、过滤版本及 epoch，空闲 30 分钟后过期。
- 收到 `OUT_OF_RANGE` 或 `resync_required` 时停止重放，重新请求列表快照，再以新 epoch 建立订阅。
- BFF 使用 `request.signal` 取消 gRPC 流，设置 private、no-store、no-transform、nosniff 并禁止反代缓冲。事件仅投影六个公共字段，Issue 时间线按动作使用固定摘要，不透传 detail。
- 浏览器按仓库、epoch 和 ID 去重。单仓撤权只清理对应订阅、游标和缓存。凭证失效或退出会清理整个会话。

### Visual thesis
OpenGit 像一台可读的本地代码主机终端。深墨黑背景承载磷光绿内容，琥珀色表示可操作状态，点阵网格和扫描线只作为材质层，信息层保持清晰、克制和高对比。

### Interaction plan
- 首屏加载采用短促的终端 boot 序列，完成后停留在稳定布局，不持续闪烁。
- SSE 新事件以列表顶部轻微插入和状态指示完成反馈，支持 `prefers-reduced-motion`。通知和首页每 30 秒按当前页起点重新取数，以更新已读状态和移除撤权条目。
- 错误、重连、快照恢复和权限失效都显示明确的终端状态行，不用静默 toast 掩盖状态变化。

### 修订后的 P0 边界
- Web 登录只承诺使用完整的非 service、无 repo 限定、无 scope 限定个人令牌换取短期 opaque session。BFF 用同一凭据调用 `Profile` 和 `ListTokens`，依靠 `crates/core/src/identity.rs:list_tokens` 触发 `Ctx::unrestricted()` 检查角色上限 5 等条件。丢弃令牌列表。首次激活和接受邀请由 og 完成并保存凭证。另签 Web 令牌须显式使用 `--role 5`，CLI 默认上限为 1。
- P0 不承诺 Web 创建仓库、Git push、MR 合并、Release 发布或管理员写操作。
- P0 的 SSE 只覆盖当前仓库，首页和通知使用轮询。
- P0 固定单 Web 副本，使用专用 SQLite session store 和 `WEB_SESSION_KEY`。
