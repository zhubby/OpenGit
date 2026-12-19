---
title: "feat: OpenGit 复古终端 Web 前端与实时 BFF"
type: feat
status: in_progress
date: 2026-12-18
revision: 5
---

<!--
[INPUT]: OpenGit 当前 gRPC/Protobuf 架构、M1/M2 产品能力、前端需求、计划审查、四身份扩展、探针、SSE 故障与隔离集群验收。
[OUTPUT]: 按现有契约实施的 Web 设计、BFF 权限、分页与下载、通知可见性、仓库 SSE 恢复、页面分期、实施进度和验收缺口。
[POS]: 前端实施入口。保留 Phase 0 决策、基础九项及扩展 34 项历史证据，P0.5 四套 38 项真实验收全通过。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit 复古终端 Web 前端实施计划

## 目标与边界

在当前 OpenGit Rust 模块化单体和 `opengit.v1.OpenGit` gRPC 契约上增加一个可自托管的 Web 客户端。前端使用 React、Next.js App Router、shadcn/ui 和 Tailwind CSS，浏览器通过同源 BFF 使用 JSON、二进制下载和 SSE。

首个 Web 交付只承诺以下可验证路径。使用已有个人令牌建立 Web 会话，浏览仓库和代码，下载源码归档，创建和处理 Issue，查看通知，并在当前仓库页面接收实时事件。MR、Release、管理员和组织页面在 P1 提供只读功能。Git 原生传输、SSH、仓库存储、权限判断和事件持久化继续由 OpenGit 服务负责。

当前协议没有 Login RPC，也没有全局事件订阅。P0 不假设这两项能力存在。前端不执行 Git push，验收用 `og` 和标准 Git 准备测试数据，再用 Web 验证浏览和协作路径。

本计划不改变 Git Smart HTTP、SSH 或 gRPC 的既有语义。BFF 只负责认证边界、显式协议转换、错误映射、流控制和浏览器响应，所有资源授权、版本条件和幂等判断仍由 gRPC 服务端重新执行。

## 现状依据和修订决策

| 事实 | 证据 | 本版决策 |
|---|---|---|
| 管理接口是 gRPC | `proto/opengit.proto`、`docs/architecture.md` | 浏览器不直接连 gRPC，使用 Next Node BFF |
| 没有 Login RPC | `proto/opengit.proto:20-24` | P0 使用已有个人令牌换取 Web 会话，另行定义 HTTP 交换契约 |
| Subscribe 需要仓库 | `EventQuery.repo`、`crates/core/src/activity.rs:list_events` | P0 只开放仓库范围 SSE，首页和通知使用轮询 |
| 长流共用 8 个名额 | `App.streams`、`crates/core/src/activity.rs:subscribe` | BFF 单副本限流，单会话最多一条 SSE，保留 Git 传输余量 |
| HTTP 层没有 JSON/SSE | `crates/http/src/lib.rs` | SSE 和 JSON 由 Next Route Handler 承载，不改 Git HTTP 路由 |
| 生成 Rust 类型已有 serde | `crates/proto/build.rs` | Protobuf 继续做领域唯一真源，BFF 只定义浏览器 envelope |
| 当前没有 Web 目录 | 仓库文件地图 | 从 `web/` 开始建立工程和设计系统 |
| 产品文档仍写无界面 | `docs/product.md`、`docs/compatibility.md` | Phase 0 同步登记受信 Web 客户端，不开放匿名仓库访问 |

## 当前实施状态

截至 2026-12-19，工作区已具备前端原型、真实 P0 页面纵向链路、独立 Web CI，以及权限矩阵、通知持久化和仓库 SSE 恢复实现。此前本地隔离的 TLS OpenGit、SQLite 和生产 Next.js 已通过基础九项真实 API 与浏览器验收，零跳过，包含评论写入、归档字节比较和 SSE 事件/登出联动。此前将基础九项、权限七项、通知五项与 SSE 十三项合并为四套 34 项验收，两轮全部通过。P0.5 新增实际 OpenGit epoch 轮换、八条共享流全满、绝对会话到期与真实 int64 事件后为四套 38 项，使用四种身份、两个私有仓库及故障注入，38 项全通过、零跳过和零 flaky。下列状态不代表全部 P0 完成。

| 范围 | 当前状态 | 证据和边界 |
|---|---|---|
| 静态 Web 原型 | 已存在 | `web/` 已提供 Next.js App Router、终端风格页面、P0/P1 信息架构、fixtures、响应式页面和 Playwright 原型回归。页面切换、收藏、通知标记和 Activity 回放在本地可操作，数据来自 fixture，回放由浏览器计时器驱动。该原型不代表真实鉴权、资源写入、归档下载或 gRPC 已接通。 |
| BFF 安全骨架 | 已实现，真实会话与本地多用户边界已验 | `web/app/api/` 已有 health、CSRF、session、logout、仓库、代码、Issue、通知、偏好和通知已读路由。会话使用 Node SQLite 与 AES-256-GCM，生产环境要求 `WEB_SESSION_KEY` 和 `WEB_SESSION_DB`。没有真实服务连接时明确返回配置错误。既有基础验收已验证临时个人令牌登录、Secure Cookie、CSRF 缺失/跨源拒绝、登出后的私有访问拒绝及重新登录。本轮多用户七项真实测试通过，权限变更对既有会话生效。 |
| 真实 P0 页面与 gRPC BFF | 本地四套 38 项通过 | 远端模式已经把登录、仓库列表/总览、README、代码树/文件、归档入口、Issue 列表/详情、评论提交、通知和历史活动接到固定 BFF。动态加载 `proto/opengit.proto`，保留固定 RPC allowlist、TLS/CA/SNI、Bearer metadata、int64 字符串、bytes Base64、错误映射和显式 JSON projection。基础九项已有代码浏览、归档字节、评论刷新与 API 回读、幂等和退出证据。Issue 创建和状态变更纳入本轮真实 API 测试，建单 UI 尚未实现。 |
| 多用户权限矩阵 | 本地七项真实测试通过 | `web/tests/permissions-live.spec.ts` 覆盖匿名 401、无权身份的私有资源/SSE/页面 404、read 浏览与普通 Issue 协作、write 修改他人 Issue、临时仓库 admin 与实例 admin 分离，以及已有会话撤权后第二仓访问保留。read 可建普通 Issue、评论和关闭自己的 Issue，不能修改他人 Issue 或 labels 等受限元数据。writer 和临时仓库 admin 的实例 admin 均为 false。完整 triage、maintain 和组织继承尚未覆盖。 |
| 真实通知 | 本地五项真实测试通过 | `web/lib/notifications.ts` 共用安全映射与 int64 分页校验。通知页按 50 条分页，工作区及顶栏的全部未读摘要持续追页，单条已读上游持久化并刷新/API 回读。来源以稳定仓库 ID 解析可见路径后跳转仓库或 Issue。30 秒与重新可见轮询按当前页起点替换记录，撤权无新增事件也清理。缺失、零和畸形已读 ID 被拒绝，不能触发全部已读。测试见 `web/tests/notifications-live.spec.ts`。 |
| 仓库 SSE | 十七项真实恢复测试及独立慢读项通过 | `/events` 和 `/events/history` 接入 `Subscribe`/`ListEvents`，保留脱敏、abort/cancel、有界队列、每会话/账号及全局 admission 和 SQLite 绑定游标。唯一 provider 从客户端已确认 ID 恢复，失效游标返回 409 并重新快照。测试覆盖 Web/OpenGit 重启、真实 epoch 轮换、分页、撤权清理、admission、429 轮询恢复、八条上游流全满、临时绝对到期和近 int64 上限事件重放。独立 `test:integration:p05` 真实暂停 TCP 读取，生成约 6500 条事件触发项数溢出，验证 resync 控制帧、先行释放、33 页完整重新快照及新事件恢复。负载阶段仅对自有实例关闭限速，既有四套恢复默认限速。真实超大事件的字节溢出和长时压力仍未验。 |
| 本地真实验收入口 | 本地四套 38 项全部通过 | `npm run test:integration:local` 默认构建后创建回环 TLS/HTTPS、SQLite、四身份、两个私有仓库、55 条通知和 3600 秒个人令牌。`web/scripts/integration-control.mjs` 仅为 runner 自有进程和临时 SQLite 提供随机秘密路径控制，不用于已有实例。`test:integration` 运行四套，runner 要求零 skipped、unexpected、flaky，并撤销四令牌、关闭控制与自有进程、删除临时数据。 |
| Web CI 与部署 | CI 已补齐，隔离集群九项通过 | `.github/workflows/ci.yml` 增加探针故障和 Helm 工具回归，标签发布依赖 Web 任务。`/api/live` 仅判断进程，`/api/ready` 检查会话密钥、SQLite 完整性/可回滚写入、OpenGit 健康及兼容版本。Chart 拒绝非单副本，提供可选 SSE Ingress。当前 Dockerfile 已重建，并在一次性 kind 完成安装、UID1001、只读根目录、PVC、Pod 重建恢复、SSE、上游故障摘流/恢复及同镜像配置升级回滚。生产 Ingress、镜像仓库发布、外部存储及跨应用版本升级仍未验。源码未推送，本轮远端 CI 未运行。 |

完整命令、fixture 和清理约定见 [Web README](../../web/README.md)，最终证据见[本地验收](../validation.md)。包含游标冷初始化修复的完整报告为 `web/playwright-report/integration-local-2026-12-19T15-08-57-702Z/summary.json`，慢读项与 38 项真实测试全通过，四个临时令牌已撤销且清理完成。普通回归为 90 项通过、114 项 live opt-in 跳过。最终镜像九项集群复验为 `web/playwright-report/cluster-final-2026-12-19T15-12-50-443Z/summary.json`，令牌、自有集群及凭据均已清理。README 为已有隔离实例保留基础九项入口，扩展四套和独立慢读项由临时 runner 执行，不向非临时实例添加故障控制。普通 fixture 回归未配置上游时跳过 live 正常，完整 runner 缺必要身份或控制时必须失败。

本轮已验证实际 epoch 轮换、八条上游长流全满、真实近 int64 上限事件、慢读队列项数溢出及恢复。会话验收缩短临时 deadline 后等待真实时间到期，没有执行默认 12 小时全周期。尚未验证长时压力、多 Web 副本、PostgreSQL Web、生产 Ingress 及跨应用版本升级回滚。完整角色继承与 Issue 建单 UI 等剩余工作继续按下文门槛推进。

## 一、目标架构和部署边界

```text
Browser
  │ same-origin HTTPS, session cookie, JSON, binary, SSE over fetch
  ▼
Next.js App Router / Node BFF (`web/`)
  ├─ explicit HTTP endpoint allowlist
  ├─ opaque Web session store and CSRF checks
  ├─ generated TypeScript gRPC client, server-only
  ├─ repo-scoped SSE adapter with bounded queue
  └─ request id, error mapping, rate limits, response projection
  ▼ TLS gRPC, target from private configuration only
OpenGit `opengit.v1.OpenGit`
  ├─ existing identity, repositories, code, issues, notifications
  ├─ `Subscribe(EventQuery)` for one repository at a time
  └─ existing authorization, version checks, idempotency and audit
```

P0 固定一个 Web 副本。Web session store 使用专用 SQLite 文件，令牌以 `WEB_SESSION_KEY` 加密保存，Cookie 只保存随机 opaque session id。P0 不支持多个 Web 副本共享会话。扩展多副本前必须提供共享 session/key store 和全局 SSE admission，不能把进程内 Map 当作生产会话存储。

OpenGit gRPC target、CA 文件、TLS hostname/SNI 和是否允许明文只来自 Web 私有环境变量。请求路径、查询参数、请求头和浏览器表单不能改变 target、证书或 gRPC method。生产环境禁止 plaintext。启动时验证证书链和配置的主机名，证书校验失败不得回退到明文。CA 轮换先同时信任新旧 CA，替换服务端证书后重建通道并验证，再移除旧 CA。

### Web 工程目录

```text
web/
  app/
    (auth)/login/page.tsx
    (auth)/activate/page.tsx
    (app)/layout.tsx
    (app)/page.tsx
    (app)/repos/page.tsx
    (app)/repos/[owner]/[repo]/layout.tsx
    (app)/repos/[owner]/[repo]/page.tsx
    (app)/repos/[owner]/[repo]/tree/[[...path]]/page.tsx
    (app)/repos/[owner]/[repo]/issues/page.tsx
    (app)/repos/[owner]/[repo]/issues/[number]/page.tsx
    (app)/notifications/page.tsx
    (app)/repos/[owner]/[repo]/(p1)/pulls/page.tsx
    (app)/repos/[owner]/[repo]/(p1)/pulls/[number]/page.tsx
    (app)/repos/[owner]/[repo]/(p1)/releases/page.tsx
    (app)/repos/[owner]/[repo]/(p1)/releases/[tag]/page.tsx
    (app)/(p1)/orgs/page.tsx
    (app)/(p1)/orgs/[org]/members/page.tsx
    (app)/repos/[owner]/[repo]/(p1)/access/page.tsx
    (app)/(p1)/admin/health/page.tsx
    (app)/(p1)/admin/audit/page.tsx
    api/health/route.ts
    api/auth/csrf/route.ts
    api/auth/session/route.ts
    api/auth/logout/route.ts
    api/session/route.ts
    api/repository-lookup/[id]/route.ts
    api/repos/route.ts
    api/repos/[owner]/[name]/route.ts
    api/repos/[owner]/[name]/preference/route.ts
    api/repos/[owner]/[name]/code/route.ts
    api/repos/[owner]/[name]/archive/route.ts
    api/repos/[owner]/[name]/events/history/route.ts
    api/repos/[owner]/[name]/events/route.ts
    api/repos/[owner]/[name]/issues/route.ts
    api/repos/[owner]/[name]/issues/[number]/route.ts
    api/repos/[owner]/[name]/issues/[number]/assignees/route.ts
    api/repos/[owner]/[name]/issues/[number]/comments/route.ts
    api/repos/[owner]/[name]/issues/metadata/route.ts
    api/repos/[owner]/[name]/issues/metadata/labels/route.ts
    api/notifications/route.ts
    api/notifications/read/route.ts
  components/
    repository-events.tsx
    app-shell/
    terminal/
    repository/
    issues/
    review/
    release/
    admin/
  lib/
    opengit/grpc.ts
    opengit/contracts.generated.ts
    api/schemas.ts
    api/errors.ts
    auth/session-store.ts
    auth/csrf.ts
    events-client.ts
    notifications.ts
    events/cursor-store.ts
    events/stream-registry.ts
  styles/globals.css
  scripts/
    test-integration.mjs
    integration-control.mjs
  tests/
    integration.spec.ts
    permissions-live.spec.ts
    notifications-live.spec.ts
    sse-recovery-live.spec.ts
    helpers/sse-live.ts
```

目录树列出 P0 的 API，P1 仅按下表新增具名处理器。路由组只负责布局和导航。P0 和 P1 仓库页共用 `/repos/:owner/:repo` 布局，避免合法仓库名如 `admin/health` 与系统页面冲突。除表内三个匿名入口外，所有服务端取数和 Route Handler 共用 `requireSession` 或 `requireAdminSession`，禁止通用 RPC 转发。登录后响应及服务端渲染数据使用 `private, no-store`，禁止按 URL 跨会话缓存。分支名用 `?ref=` 编码，支持含斜杠的名称。P0 仓库 API 统一使用 `/api/repos/:owner/:name/...`，只接受已校验的 `owner/name`，不把含斜杠的 repo 字符串塞进单段参数。通知只含稳定仓库 ID，点击时经下表专用查询解析可见的最新路径。Release 的 tag 和附件名均按 UTF-8 编码为单段无填充 Base64url，解码后分别映射到 `AssetKey.tag` 和 `AssetKey.name`，支持含斜杠的标签。

## 二、技术栈与契约边界

| 层 | 选择 | 约束 |
|---|---|---|
| UI | React + Next.js App Router | Server Components 负责初始读取，Client Components 只承担表单、局部状态和实时状态 |
| 样式 | Tailwind CSS + shadcn/ui | 使用 CSS variables 主题 token，组件源码进入 `web/components/ui` |
| 领域契约 | `proto/opengit.proto` | 继续作为资源、权限错误、分页和流式消息的唯一真源 |
| TypeScript RPC | `ts-proto` + Node `@grpc/grpc-js` | 服务端生成，固定 generator 版本，`forceLong=string`，bytes 保持 `Uint8Array` |
| Rust DTO 契约 | `ts-rs`，仅在必要时使用 | 只导出 Rust 专属 BFF DTO，不能重复声明 proto 领域对象 |
| BFF | Next Route Handlers，Node runtime | 只做显式映射、认证、错误、限流和流控制 |
| 实时 | 仓库范围 BFF SSE + `Subscribe` gRPC | 单会话最多一条，通知和首页使用轮询 |
| 测试 | Rust 集成测试 + TypeScript 单测 + Playwright | 使用真实 OpenGit 进程和真实 gRPC 契约，不用静态 mock 代替权限路径 |

`ts-proto` 的生成命令在 Phase 0 固定并记录版本。生成服务只在 Node 服务端运行，生成目录禁止手工编辑。浏览器只依赖 BFF JSON schema 和 SSE envelope。

### BFF endpoint allowlist

| HTTP endpoint | 允许的 RPC | scope/门禁 | 行为 |
|---|---|---|---|
| `GET /api/health` | `Health` | 匿名 | 仅返回就绪和版本兼容标志 |
| `GET /api/auth/csrf` | 无 | 匿名或 session | 初始化 CSRF Cookie，登录成功时轮换 |
| `POST /api/auth/session` | `Profile`、`ListTokens` | 匿名，HTTPS、Origin + CSRF、body ≤ 8 KiB、失败限速 | 两次调用均成功才建立 opaque session |
| `GET /api/session` | `Profile` | session | 返回当前用户最小资料 |
| `POST /api/auth/logout` | 无 | session + CSRF | 删除服务端 session 和 Cookie |
| `GET /api/repos` | `ListRepositories` | session | `Page.after` 用十进制字符串 |
| `GET /api/repository-lookup/:id` | `GetRepository` | session | 仅接受 32 位小写十六进制稳定 ID，只返回当前可见的 owner、name |
| `GET /api/repos/:owner/:name` | `GetRepository`、`GetPreference` | full personal session | 显式聚合，不接受 method 参数 |
| `PUT /api/repos/:owner/:name/preference` | `SetPreference` | full personal session + CSRF | 同时提交 star、watch 和 mute 三个布尔值，避免缺省值覆盖 |
| `GET /api/repos/:owner/:name/code` | `ReadCode`、`CompareVersions` | `code:read` | bytes 使用 `dataBase64` |
| `GET /api/repos/:owner/:name/archive` | `Archive` | `code:read` | 只接收 `ref` 并映射为 revision，返回二进制 tar 流 |
| `GET /api/repos/:owner/:name/issues` | `ListItems` | `issues:read` | 固定 `kind=issue`，`after` 为十进制字符串 |
| `POST /api/repos/:owner/:name/issues` | `CreateIssue` | `issues:write` + 幂等键 | 只接受显式 schema |
| `GET /api/repos/:owner/:name/issues/:number` | `GetItem`、`Timeline`、`ListComments` | `issues:read` | 三个固定调用，不接受 RPC 名称 |
| `PATCH /api/repos/:owner/:name/issues/:number` | `GetItem`、`UpdateItem` | `issues:read`、`issues:write` | version 必填，不自动重试 |
| `PUT /api/repos/:owner/:name/issues/:number/assignees` | `GetItem`、`SetAssignees` | `issues:read`、`issues:write`，仓库角色 ≥ 2 | version 必填，不自动重试 |
| `GET /api/repos/:owner/:name/issues/metadata` | `ListMetadata` | `issues:read` | 只返回当前 repo 的 labels/milestones |
| `PUT /api/repos/:owner/:name/issues/metadata/labels` | `PutLabel` | `issues:write`，仓库角色 ≥ 2 | 仅创建和更新，固定 `remove=false` |
| `POST /api/repos/:owner/:name/issues/:number/comments` | `GetItem`、`Comment` | `issues:read`、`issues:write` + 幂等键 | 仅新增正文与可选 `replyTo`，固定 `id=0` |
| `GET /api/repos/:owner/:name/events/history` | `GetRepository`、`ListEvents` | `events:read` | 首次快照、轮询回退和 resync，BFF 从事件最大 id 派生 `meta.nextAfter` 并原样返回 epoch |
| `GET /api/repos/:owner/:name/events` | `GetRepository`、`Subscribe` | `events:read` | 仅该 `repo`，一条长流 |
| `GET /api/notifications` | `ListNotifications` | full personal session | 轮询，BFF 用最后返回的通知 event id 派生 `meta.nextAfter`，不伪造 proto 游标 |
| `POST /api/notifications/read` | `MarkRead` | full personal session + CSRF | 仅接受正数通知 ID，拒绝缺失或 0 触发全部已读 |
| `GET /api/p1/admin/health` | `Profile`、`Health`、`Stats`、`GetMonitoring` | admin session | 固定脱敏 projection |
| `GET /api/p1/admin/audit` | `Profile`、`Audit`、`ListAccessLog` | admin session | 独立分页和事件 projection |
| `GET /api/p1/repos/:owner/:name/pulls` | `ListItems` | `issues:read` | 固定 `kind=mr` |
| `GET /api/p1/repos/:owner/:name/pulls/:number` | `GetItem`、`ListReviews`、`ListMergeVersions`、`MergeStatus`、`ListChecks` | `issues:read` | 先校验 MR，按选定版本 head 查检查项 |
| `GET /api/p1/repos/:owner/:name/pulls/:number/history` | `GetItem`、`ListReviewHistory` | `issues:read` | 按版本和分段游标读取评审 |
| `GET /api/p1/repos/:owner/:name/pulls/:number/diff` | `GetItem`、`ListMergeVersions`、`ReadCode` | `issues:read`、`code:read` | 按版本固定 `action=diff`、`base=ancestor`、`revision=head`，与 og 一致 |
| `GET /api/p1/repos/:owner/:name/releases` | `ListReleases` | `releases:read` | 只读列表 |
| `GET /api/p1/repos/:owner/:name/releases/:tag` | `GetRelease`、`ListAssets` | `releases:read` | 读取可见版本和附件 |
| `GET /api/p1/repos/:owner/:name/releases/:tag/assets/:asset` | `Download` | `releases:read` | 独立二进制响应 |
| `GET /api/p1/orgs` | `ListOrganizations` | full personal session | 显式列表 projection |
| `GET /api/p1/orgs/:org/members` | `ListMembers`、`GetOrgPolicy` | full personal session + org membership | 仅成员可读取团队及继承关系 |
| `GET /api/p1/repos/:owner/:name/access` | `ListCollaborators`、`ListRefRules` | full personal session + 仓库可读 | 协作者和引用规则，只读 |

所有受保护入口均要求完整个人会话。表内 scope 说明底层操作权限，角色由 OpenGit 每次检查。管理员入口另以同一凭据调用 `Profile(User{})` 复核 admin，失败时不调用后续 RPC。所有 endpoint 校验路径、查询和请求体，未知字段拒绝。仓库资源以已校验的 `owner/name` 寻址，只有专用路径解析接口接受客户端传入的稳定仓库 ID。owner、仓库名和组织名按 `crates/core/src/store.rs:name` 校验。BFF 不允许转发任意 metadata、method、target 或 gRPC header。所有需要完整个人令牌的 P0 endpoint 只接受本节定义的 full personal session，受限 scope 或 service token 不得通过 session exchange。

Issue 和 MR 共用编号空间。对单项先用路径中的仓库和正数编号调用 `GetItem`，校验 `kind` 后才读取详情或修改。类型不符返回 404，后续操作用返回的稳定仓库 ID。建单限标题、正文、标签、里程碑和指派。修改限版本、标题、正文、状态、标签和里程碑，指派由独立入口处理。只有作者或角色 ≥ 2 可编辑，标签、里程碑和指派要求角色 ≥ 2。评论映射 `replyTo → reply_to`，由上游检查同仓同项，拒绝客户端传入编辑、评审定位、作者或版本字段。依据为 `crates/core/src/issues.rs` 和 `proto/reviews.proto`。

### HTTP envelope、数字和二进制

BFF 不使用一个通用的 `nextCursor` 字段覆盖所有资源。成功的 JSON 统一为 `{data, meta?}`。下表确定各资源的输入和返回字段，分页参数及 `meta` 见后表。没有列出的写字段一律拒绝。二进制、SSE 和 204 无 JSON 包装。

| 资源 | 请求限制 | 成功响应的 data 或状态 |
|---|---|---|
| 健康、CSRF、会话 | 健康和 CSRF 无参数，只有登录接收 token，退出无正文 | 健康返回 `ready, compatible`。登录和当前会话返回 `login, display, admin, expiresAt`。CSRF 初始化及退出返回 204 |
| 仓库和偏好 | 列表允许 `query`，固定 `deleted=false`。偏好只接收三个布尔值 | 列表 `repositories[]`，每仓仅含 `id, owner, name, description, branch, role, archived, internal, topics`。详情返回 `repository, preference`，偏好写回 `star, watch, mute`。ID 解析限 `owner, name` |
| 代码 | `action` 从下表选取，`ref` 映射到 revision，按动作接收 path、base。单独的 `action=compare` 仅映射到 CompareVersions，接收 base、head、path | 普通读取见 ReadCodeResponse。比较返回 `base, head, commits[], files[]` 和两组分页元数据 |
| Issue 与 MR | 列表允许 `state, author, assignee, label, milestone, query`。建单为 `title, body, labels, milestone, assignees`。PATCH 仅允许版本和上文所列字段，省略保留，空数组清空标签。指派为 `version, assignees` | 列表 `items[]`，Issue 详情 `item, timeline[], comments[]`，建单、编辑和指派返回 `item`。仅返回当前类型的字段 |
| 标签与评论 | 标签为 `name, color, description`，评论为 `body, replyTo?` | 元数据 `labels[], milestones[]`，写入分别返回 `label` 或 `comment` |
| 历史与通知 | 事件续读见第六节。通知支持 `unread`，已读写入仅接收 `id` | 历史 `events[]`，通知见 NotificationPage，标已读返回 204 |
| MR 详情与历史 | 详情和差异的版本号可选，未选时使用最后一条快照。仅从该 MR 快照提取 OID，拒绝客户端指定比较基准 | 详情 `item, versions[], status, checks[]`，按需附加 `reviews[]`，历史 `versions[]`，差异见 ReadCodeResponse。合并状态只描述当前分支，检查项标明所选 head |
| Release | 列表不接受草稿权限参数，详情和下载的 tag 非空，附件按名称寻址 | 列表 `releases[]`，详情 `release, assets[]`，附件仅含 `name, size, sha256` |
| 组织及仓库权限 | 组织和仓库均从路径读取，不接收代查身份 | 分别返回 `organizations[]`、`members[], policy`、`grants[], rules[]`，规则和检查项去除令牌 ID |
| 管理 | 健康无参数。审计使用独立的事件及访问日志游标 | 健康仅含就绪、版本、用户与仓库数、请求数、错误数、活跃流数和剩余空间。审计分别返回 `events[]`、`accessLog[]` |

MR 版本评审按 [评审历史](../reviews.md) 逐段加载。仅在显式请求 `includeReviews=true` 时用 `ListReviews` 补充全部决定，包括没有快照的导入记录。该无分页调用不阻塞默认详情。无历史快照、旧提交不可达或分支已删除时，对应面板显示不可用，保留仍有权读取的工作项和历史。鉴权失败按错误表处理。

```ts
type ApiError = {
  code: string
  message: string
  requestId: string
  retryable: boolean
  resyncRequired?: boolean
}

type ApiFailure = { error: ApiError }

type WebRepository = {
  id: string
  owner: string
  name: string
  description: string
  branch: string
  role: string
  archived: boolean
  internal: boolean
  topics: string[]
}

type RepositoryPage = {
  data: { repositories: WebRepository[] }
  meta: { nextAfter?: string }
}

type PublicEvent = {
  id: string
  repo: string
  actor: string
  action: string
  number: string
  created: string
}

type NotificationPage = {
  data: { notifications: { event: PublicEvent; read: boolean }[] }
  meta: { nextAfter?: string }
}

type ReadCodeResponse = {
  data: { dataBase64: string; truncated: boolean; oid: string }
}
```

所有 `int64` 和 `uint64` 在 JSON 中使用十进制字符串。入站按字段符号和位宽校验规范十进制，拒绝小数、指数、负游标、越界和精度丢失。除单仓历史固定每页 200 条外，可分页的列表默认 50 条，每页 1 到 200 条。每次变更查询条件从头读取。空页结束翻页，轮询保留上次位置。

| 操作 | 续读规则 |
|---|---|
| `ListRepositories` | 末项 `Repository.cursor` 作为 `meta.nextAfter`，传给 `Page.after` |
| `ListItems` | 末项 `number` 作为 `Filter.after`，限定仓库与类型 |
| `ListNotifications` | 按 ID 升序，末项 `event.id` 作为下一页 `Inbox.after`。切换过滤或标记已读后重取首屏。禁止把单页长度当总数 |
| `ListEvents`、`Audit` | 最大事件 ID 作为 `after`。前者返回 `meta.epoch` 并执行上游代次校验，后者使用下行的独立元数据 |
| `ListAccessLog` | 独立偏移量加本页行数传入 `Page.after`，不使用缺省的事件 ID。审计与访问日志分别返回 `meta.audit`、`meta.accessLog`，各含 epoch 和 nextAfter，代次变化时重取 |
| `ListReviewHistory` | 首次显式传空 `cursor`。有 `next_cursor` 时原样回传且 `before=0`，否则按非零 `next` 设置 `before` 并传空 `cursor` |
| `CompareVersions` | 锁定首屏返回的 base、head 提交。分开映射 `next → after` 和 `next_file → file_after`，分别依据 `truncated` 和 `files_truncated` 续读 |
| `ReadCode` | 固定动作集合为 refs、tree、file、log、diff。仅 log 使用 skip，续页固定首屏返回的 oid，按完整记录数增加 skip。2 MiB 字节截断独立于分页，标识不完整且不解析残行 |
| `Timeline`、`ListComments`、组织及 Release 列表 | 上游无翻页参数，禁止虚构续页。Timeline 最多返回最早 200 条，满页时标记可能不完整，评论和当前状态独立展示 |

`bytes` 在小型代码 JSON 响应中使用 Base64，禁止把 bytes 直接转为 JavaScript number 或普通字符串。P0 `Archive` 和 P1 `Download` 使用独立二进制响应，上传不在本期范围。

下载只支持整文件，忽略 Range 并返回 `Accept-Ranges: none`。归档固定 tar，附件固定 `application/octet-stream`，文件名剔除控制字符、引号和路径分隔符，始终 attachment。附件只在上游 gRPC 最终状态为 OK 后正常结束响应，禁止提前按声明大小结束。按下游背压逐块转发，默认每次上限 1 GiB，30 秒无进展取消，上游或浏览器中断和会话失效立即释放流。Web 下载全局最多两条，每会话一条。发头前失败按下方错误表返回，超预算返回 413。发头后超限、撤权、校验失败或断流均中止响应并记录 requestId，禁止追加 JSON 或标记成功。

两期共用以下错误映射，登录鉴权失败按第三节处理。`UNAUTHENTICATED` 映射 401，`NOT_FOUND`、不可见资源和类型不符映射 404，已知资源操作权限不足与管理门禁的 `PERMISSION_DENIED` 映射 403，`INVALID_ARGUMENT` 映射 400，`ALREADY_EXISTS` 映射 409，`ABORTED` 映射 409，`FAILED_PRECONDITION` 映射 412，`RESOURCE_EXHAUSTED` 映射 429，`OUT_OF_RANGE` 映射 409 并附 `resyncRequired`，`UNAVAILABLE` 映射 503，`DEADLINE_EXCEEDED` 映射 504，其余映射 500。错误消息只用固定文本，禁止回传上游原始错误。BFF 生成 `requestId`，写入响应 `x-request-id` 和结构化日志。每个上游调用都用 gRPC metadata `x-request-id` 传递同一 ID。日志只含该 ID、路由模板、RPC 名、状态、耗时、流字节数和结束原因。当前后端不保证回显，关联以 BFF 日志为准。

### 事件安全摘要

`Timeline`、`ListNotifications`、`ListEvents`、审计和 SSE 只从上游事件复制 `PublicEvent` 六个字段。按当前身份检查资源可见性。事件正文 `detail`、原始策略、令牌标识、邀请对象和内部错误均不返回。通知只在此基础上增加 `read`，代次属于分页元数据。

Issue 详情已用 `GetItem` 校验类型和可见性。时间线以 actor、number、created 和固定动作词典生成摘要，`issue.created` 显示“创建 Issue”，`issue.assigned` 显示“更新指派”，`item.updated` 显示“更新 Issue”，`comment` 显示“评论有变更”。未知动作显示“工作项有变更”。标题、状态和指派读取当前 `GetItem`，评论正文只来自 `ListComments`。不从事件推测关闭原因、旧值或历史评论内容。

### 写操作和幂等

仅 `CreateIssue` 和 `Comment` 接受 `idempotency-key`。浏览器为每次新提交生成一个唯一键，BFF 校验 1 至 128 字节可打印 ASCII，原样传给对应写 RPC。网络结果未知时，先刷新详情，重试同一次提交须使用原键和相同请求。上游按令牌、方法和键去重，换参数复用键返回 409。其余写操作拒绝幂等键且不自动重试。版本过期保留草稿，刷新当前数据后由用户确认再提交。

## 三、认证、会话和安全

### Web session exchange

现有协议没有 Login RPC。`POST /api/auth/session` 仅接受 HTTPS body `{ token: string }`。BFF 以同一凭据顺序执行 `Profile(User{})` 和 `ListTokens(Empty{})`。前者只取当前身份，后者进入 `crates/core/src/identity.rs:list_tokens` 的 `Ctx::unrestricted()`，由 `crates/core/src/store.rs` 强制无 scope、无仓库限制、角色上限 5 且非 service。只用第二次调用的成功状态，立即丢弃列表，不匹配令牌 ID，不缓存、记录或返回凭证元数据。两次调用合计超时 5 秒，认证或权限失败统一 401，限流返回 429，依赖故障返回 503 或 504，均不签发会话。

成功时生成新的 256 位随机 session id，令牌加密写入 Web 专用 SQLite，若浏览器已有会话则同时撤销旧会话并取消其流。原个人令牌继续有效，退出仅销毁 Web 会话。登录表单清空输入，禁止写入客户端持久存储或回显。首次接入页面提供 [og 接入指引](../cli.md)，由 `og auth activate` 或 `og auth accept-invite` 保管只返回一次的 Credential，建议另用 `og auth token create web --role 5 -o /secure/web.token` 签发可独立撤销的凭证，不传 `-R`、`--scope` 或 `--service`。CLI 默认角色上限为 1，无法通过交换。上限 5 不改变用户实际仓库权限。P0 不在 BFF 消耗激活密钥或邀请码，避免退出后丢失唯一凭证。开放原生 Web 激活前须先实现可重复登录的凭证交付与恢复流程。

session 表至少保存 `id_hash`、`login`、`token_ciphertext`、`created_at`、`expires_at`、`last_seen_at` 和 `revoked_at`。`token_ciphertext` 使用带认证的 AEAD 加密，密文绑定会话 ID 哈希和登录名。Web session SQLite 文件和密钥文件仅限服务用户访问。会话最长 12 小时，绝对过期后必须重新交换 token。登出、上游 token 失效、账号停用或收到 401 时撤销 session。使用 AES-256-GCM，每次写入生成独立随机 96 位 nonce 并保存认证标签。`WEB_SESSION_KEY` 必须是 Base64 编码的 32 字节随机密钥，缺失或格式错误时拒绝启动。密钥轮换、恢复旧 Web 卷时清空会话和关联游标，拒绝恢复已撤销的会话。过期行按第六节清理周期删除。

Cookie 使用 `__Host-opengit_session`，属性为 `HttpOnly`、`Secure`、`Path=/` 和 `SameSite=Lax`。不设置 Domain。日志、URL、错误、遥测和 Client Component props 中不得出现 token 或 session 明文。

### CSRF、CSP 和输入输出安全

- `GET /api/auth/csrf` 为登录页面初始化独立、随机、非 HttpOnly 的 `__Host-opengit_csrf` cookie。该 Cookie 使用 `Secure; Path=/; SameSite=Lax` 且不设 Domain。所有 POST、PUT、PATCH、DELETE 要求 `Origin` 严格匹配配置的 Web origin，并要求该 cookie 与 `X-CSRF-Token` 值相等。缺失、跨源或不匹配返回 403。CSRF 值按 session 轮换，登出时删除。
- 除匿名健康和 CSRF 初始化外，SSE 和只读 GET 需要 session，免写校验，且 `repo` 过滤完全由服务端授权。
- BFF 默认发送按响应生成 nonce 的 CSP、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 和禁止 framing 的响应头。禁止 `unsafe-eval`，除非框架构建明确要求并有单独审查记录。
- P0 正文与事件摘要只按纯文本展示。P1 若渲染 Markdown，须关闭 raw HTML，生成后按元素和属性白名单清洗。链接仅允许同源相对地址及 HTTPS，拒绝协议相对地址、危险协议、内嵌媒体和事件属性。代码和 diff 始终文本转义。
- Event SSE 只输出字段白名单 `id`、`repo`、`actor`、`action`、`number`、`created`。`detail` 不在 P0 透传。需要详情时重新调用固定 JSON endpoint。
- Archive 文件名由服务端根据已验证 repo 和 revision 生成。响应使用固定 `application/x-tar`、安全 `Content-Disposition: attachment` 和 `nosniff`。P1 附件固定使用 `application/octet-stream` 和同样的文件名校验，空名、点路径及保留名回退到安全名称。
- BFF gRPC target、CA、SNI 只能来自私有配置。BFF 仅用正在交换的令牌或当前服务端会话解密的令牌组装 Bearer metadata，忽略外部 Authorization。用户输入不能触发 SSRF 或改变上游地址。
- 登录请求 body 上限为 8 KiB。匿名交换每 IP 每分钟最多 10 次，成功登录后每 session 每分钟 120 个请求、每账号 240 个请求。全局按实际 gRPC 调用计数，默认每分钟 3000 次，部署时与上游 `RATE_PER_MINUTE` 和共享出口余量对照调整。超限返回 429 和 `Retry-After`。只信任配置代理覆盖后的来源地址，失败信息保持统一。

匿名 Health 只通过固定投影返回 `ready` 和兼容版本标识。数据库类型、schema、路径、统计和 admin 事件只能通过受保护的 admin endpoint 读取。

## 四、复古终端视觉系统

### 视觉主张

OpenGit 像一台可读的本地代码主机终端。深墨黑作为主工作面，磷光绿承载导航和成功状态，琥珀色用于需要注意或等待的状态，点阵网格和扫描线只负责材质感。

### Token 初稿

| Token | 初稿用途 |
|---|---|
| `--terminal-bg` | 主背景，接近墨黑而非纯黑 |
| `--terminal-surface` | 侧栏、代码面板和浮层 |
| `--terminal-fg` | 主文本，达到 WCAG AA 对比度 |
| `--terminal-muted` | 时间、辅助信息和禁用态 |
| `--terminal-green` | 主操作、在线、通过、已同步 |
| `--terminal-amber` | 等待、草稿、需要处理 |
| `--terminal-red` | 失败、撤销、危险操作 |
| `--terminal-blue` | 链接和信息提示，严格控制用量 |
| `--terminal-grid` | 点阵或扫描线纹理，不能承载信息 |

Token 通过 shadcn 的语义变量映射到 `background`、`foreground`、`primary`、`muted`、`border` 和状态色。默认深色，后续可增加高对比浅色模式。所有状态不能只依赖颜色，必须带文字、图标或符号。

### 字体、材质和动效

标题和短标签使用像素感显示字体。正文、代码和数据使用可读等宽字体。字体作为本地静态资源或系统等宽回退，离线部署不依赖 Google Fonts。扫描线、噪点和 CRT 光晕保持低对比，并在 `prefers-reduced-motion` 下关闭动态效果。

核心组件包括 `TerminalFrame`、`CommandBar`、`RepoTree`、`ActivityStream`、`StatusLine`、`DataTable`、`Timeline`、`CodeViewer`、`ReviewThread`、`ReleasePanel` 和 `AdminMetricStrip`。P0 实现 `TerminalFrame`、`CommandBar`、`RepoTree`、`ActivityStream`、`StatusLine`、`DataTable`、`Timeline` 和 `CodeViewer`，其余随 P1 页面加入。

动效限于首次进入 App Shell 的 300 至 500ms boot 序列、SSE 事件一次性插入过渡和连接状态文本变化。无障碍模式下不闪烁、不自动滚动、不依赖动画表达状态。

## 五、页面信息架构和分期

### P0 vertical slice

| 页面 | RPC 或数据来源 | 关键交互 | 实时策略 |
|---|---|---|---|
| token 会话、首次接入指引 | `Profile`、`ListTokens`、og 使用说明 | 建立会话、错误恢复、退出、再次登录 | 不建立 SSE |
| 工作区首页 | `ListRepositories`、`ListNotifications` | 可见仓库、未读通知、跳转 | 通知每 30 秒轮询 |
| 仓库列表与总览 | `ListRepositories`、`GetRepository`、`GetPreference`、`ListEvents` | 过滤、收藏、关注、复制仓库页面地址 | 列表不订阅，总览复用仓库 SSE |
| 代码浏览 | `ReadCode`、`CompareVersions`、`Archive` | 分支/标签切换、目录树、源码、归档下载 | 当前仓库 ref 事件提示 |
| Issue 列表与详情 | `ListItems`、`GetItem`、`Timeline`、`ListComments` | 建单、评论、指派、关闭/重开、标签 | 当前仓库 SSE，事件后刷新详情 |
| 通知 | `ListNotifications`、`MarkRead` | 未读过滤、已读、来源跳转 | 30 秒轮询，页面可见时刷新 |

首页显示可见仓库和最早待处理的未读通知，遵循 `crates/core/src/activity.rs:list_notifications` 的升序。首页和通知页每 30 秒及重新可见时，按当前页原始 after 和过滤条件重读并替换整页，移除不再可见的记录。已读记录从未读视图移除，在全部视图更新状态。只有翻页才使用 nextAfter。末页收到新记录时更新列表，满页提供继续查看入口。请求按会话、过滤条件和页起点隔离，忽略迟到响应。点击通知先解析仓库，找不到时清理旧项。无对应 Web 详情的事件跳到仓库总览。

P0 不承诺 Web 创建仓库、Git push、MR 合并、Release 发布或管理员写操作。仓库、分支和测试事件由 `og`、标准 Git 和测试脚本准备。这样可以验证前端和 BFF，不把已有 CLI/Git 能力误计为 Web 功能。

### P1 vertical slices

P1 endpoint 先使用上方的显式 allowlist。新增 RPC 或字段必须先更新 allowlist、schema、scope 和负向测试，不能通过动态路径泛路由临时放行。

| slice | 内容 | 前置条件 |
|---|---|---|
| P1-A MR/Review | MR 列表、差异、评审、检查、合并状态和版本冲突 | 固定 `Item`、`ReviewHistory`、`MergeStatus` JSON schema |
| P1-B Release | Release 列表、详情、资产下载和安全文件名 | 固定 `Download` 二进制路由和资产 MIME 策略 |
| P1-C Admin | 健康投影、Stats、Monitoring、审计和 admin 门禁 | 固定管理员 session、脱敏字段和部署权限 |
| P1-D 组织权限 | 组织、成员、团队、协作者和分支规则 | 固定 role/scope 映射和负向验收 |

P2 再考虑 Wiki、片段、项目看板、搜索、Webhook、导入导出、备份恢复向导、多 tab BroadcastChannel 和全局事件订阅。全局事件订阅必须先补后端安全语义，不能从 P2 描述提前回流到 P0。

## 六、仓库范围 SSE 设计

### HTTP 端点和游标

每次请求先校验会话并用 `GetRepository` 将路径解析为当前可读的稳定 ID。实例 epoch 只表示数据代次。任何历史读取和订阅都由 gRPC 再次按此 ID 鉴权。

1. 首次调用 `GET /api/repos/:owner/:name/events/history` 省略游标，BFF 发起 `ListEvents`，固定 `after=0`、空 epoch、`limit=200`。返回 `data.events` 和 `meta.{epoch,nextAfter}`，空页沿用传入 after。按升序读到不足 200 条，满页继续，分批让出渲染时间，活动窗只保留最近 200 条。当前没有查询最新事件 ID 的 RPC，首次追赶耗时随历史长度增长。追赶不阻塞代码和 Issue 首屏，限制历史请求频率，遇到 429 按 Retry-After 从已处理位置继续。刷新当前工作项后从已处理的位置建立订阅，期间新增事件由订阅补齐。
2. 历史续读及轮询要求 `after` 和 `epoch` 成对提供。仓库 layout 中只有一个 provider，用同源 fetch 消费 `GET /api/repos/:owner/:name/events?epoch=...` 的 SSE，通过 `Last-Event-ID` 指明最后已处理 ID，首个空快照传 0。BFF 将其映射到 `Subscribe(EventQuery { repo, after, limit: 200, epoch })`。HTTP 状态和退避由 provider 统一处理，避免双重重连。事件 ID 为非负 int64 十进制字符串，使用 BigInt 检查范围。
3. 单副本 SQLite 的 `web_event_cursors` 表以 `(session_id_hash, login, repo_id, filter_version, epoch)` 唯一定位，过滤版本固定为 `repo-v1`。另存 `max_issued_id`、`updated_at`、`expires_at`。历史页返回或事件入流前原子更新已签发上界，旧页和第二个 tab 不能降低上界。续读位置始终取客户端已处理值，禁止用上界替代确认，允许重放并按 `(repo_id, epoch, id)` 去重。
4. 每次续读校验上述绑定、有效期和 `0 ≤ after ≤ max_issued_id`。记录缺失、过期、代次不匹配、越过上界或上游 `OUT_OF_RANGE` 时，开流前返回 409 和 `resyncRequired`，流中尽力发送 `resync_required` 后断开。客户端清空该仓库旧代次的活动、去重集和游标，重新执行第 1 步。
5. 游标空闲 30 分钟失效，活动流心跳及历史续读刷新，绝不超过会话绝对期限。启动时和每 5 分钟删除过期行。重启只复用经鉴权且未过期的行，存储丢失按缺失处理。登出或会话撤销立即取消关联流并删除游标。仓库撤权仅关闭该仓库流、清理其游标及页面缓存，保留其他仓库的有效会话。

BFF 将事件映射为以下 envelope，不透传 `detail`。

```text
event: opengit.event
id: 1842
data: {"id":"1842","repo":"72a46626870242ff8549447a9777ee21","actor":"bob","action":"issue.created","number":"7","created":"1797552000"}

: heartbeat

```

### 重连和资源控制

- 使用 Node Route Handler，监听请求 abort 和响应流 cancel，关闭 gRPC 订阅并在清理路径释放名额。每次推送和心跳检查会话撤销及绝对期限。仓库切换后丢弃旧连接的迟到响应。
- 响应设置 `text/event-stream`、`Cache-Control: private, no-store, no-transform` 和 `X-Accel-Buffering: no`。15 秒发一次注释心跳，45 秒无字节视为失联，反代读取超时至少 60 秒。解析器须覆盖分块、跨块 UTF-8、空行和注释。
- 历史或订阅响应为 401 或流中收到 `session_expired` 时停止并转登录。403、404 或 `access_revoked` 停止仓库重试。网络失败按 1、2、4、8、16、30 秒退避，连续六次失败后降级。开流前超额返回 429 和 `Retry-After`，流中容量不足发送 `live_unavailable` 后关闭。控制事件不带 id，不推进游标。
- 每条队列最多 64 个事件或 256 KiB，任一达到上限即停止上游读取，能写则发送 `resync_required` 后关闭，无法写入则直接中断。只有 `resync_required` 或带 `resyncRequired` 的 409 才清空进度并重读历史。无控制消息的断流从最后成功处理的位置恢复。
- 单进程 Web 服务默认 `WEB_SSE_MAX=2`，每会话及每账号各限一条，第二个 tab 降级。SSE 上限与 Web 下载上限合计不超过 4，为上游共享的 8 个名额留余量。其它 Git、LFS 客户端仍可先占满名额，BFF 不保证上游有保留槽。
- 降级状态显示 `LIVE_UNAVAILABLE`，可见页面每 30 秒轮询 `events/history`，有变更时合并刷新 Issue。满页接着读，遇到 429 保留进度并等待 Retry-After，禁止从头循环。重试订阅前等待当前轮询完成并暂停计时器，失败时按状态恢复轮询或停止。首页和通知独立轮询，不占用 Subscribe。

### SSE 验收

1. 两个页面在同一 repo layout 内只建立一条 gRPC Subscribe。
2. 覆盖空页、跨 200 条、ID 大于 2⁵³、并发 tab、断流后重放和重启。已处理的事件不会重复显示，未确认的事件不丢失。
3. 游标丢失、过期、超过上界或 epoch 变化后页面先取快照，再恢复订阅，并显示 `RESYNC REQUIRED` 直到完成。
4. 事件队列满、session 失效、撤权、上游 8 流满和 BFF abort 都有明确状态和日志。
5. 不同 repo、无权 repo、另一个用户的 Last-Event-ID 和伪造 epoch 都不能泄露事件。
6. 同时占满 Git、归档和 SSE 资源时，`ListRepositories`、`ListItems` 和 `ListNotifications` 仍可响应。

## 七、分阶段实施

### Phase 0 · 契约、安全和部署冻结

- 记录本版 ADR，冻结 P0 repo-scoped SSE、通知轮询、Web token exchange、opaque session、SQLite 游标表及清理规则、单 Web 副本和 `WEB_SSE_MAX`。
- 固定 `ts-proto`、`@grpc/grpc-js`、Node、Next、React 和 Tailwind 版本，记录 proto 生成命令、`forceLong=string`、bytes 和 Node TLS 配置。
- 建立 endpoint allowlist、请求 schema、scope、分页、数字/bytes、错误、二进制下载、request id 和 idempotency 表。
- 固定 CSRF、CSP、Markdown sanitizer、事件字段 allowlist、限流、SSRF、Health 脱敏和 TLS CA/SNI 规则。
- 更新 `docs/product.md`、`docs/architecture.md`、`docs/compatibility.md`、`README.md`、`docs/deploy.md` 和目录地图，登记受信 Web 客户端、单副本 Web 部署和反代 SSE 要求。

**验收**：所有 P0/P1 契约有可执行 schema 或测试条目。文档不再把全局 SSE 或 Login RPC 当成现成能力。

### Phase 1 · Web 基础和视觉系统

- 初始化 `web/`、TypeScript、Next App Router、Tailwind、shadcn、测试、固定字体和环境变量校验。
- 建立 CSS token、终端材质、`TerminalFrame`、`StatusLine`、`CommandBar`、响应式布局、错误页、加载页和 reduced-motion 处理。
- 只为 P0 页面建立骨架，不接入未冻结的 P1 路由。

**验收**：1440px 和 390px 截图布局稳定，键盘可导航，文本对比度达标，材质不会影响阅读。

### Phase 2 · BFF 会话和 P0 契约

- 实现 session store、token exchange、og 接入指引、logout、CSRF 和 session expiry。
- 实现 P0 allowlist Route Handler、schema 校验、错误映射、request id、限流和 gRPC TLS。
- 实现 `ListRepositories`、代码读取、archive、Issue、通知和 projection 测试。

**验收**：完整凭证可登录、退出并再次登录。无 scope 但角色上限小于 5、单仓、service、带 scope、过期、撤销和停用凭据均不产生会话。除登录表单输入与 HTTPS 请求体外，令牌不出现在浏览器状态、URL、日志或响应。未知 endpoint、未知字段、伪造 target、跨源写请求和越权 repo 均被拒绝。

### Phase 3 · P0 页面和 fixtures

- 用 `og` 和标准 Git 建立固定 fixture。至少包含 owner、reader、admin、无权用户，`alice/demo` 仓库，默认分支、第二分支、中文路径、Issue、评论和通知事件。另用 og 预置同仓 MR，仅供 Issue 接口类型隔离测试。
- 实现会话、首页、仓库/代码、归档、Issue 和通知页面。
- 页面断言包含首屏数据、分页、空状态、404、403/隐藏资源、过期 version、重复提交和退出后重定向。

| 场景 | 预置数据与操作 | 断言 |
|---|---|---|
| 会话 | 用 og 完成激活或邀请，准备完整、受限及失效令牌。登录、退出、后退并重新登录 | 仅完整个人令牌可建会话，退出后私有页面不可读，再次登录使用新会话 |
| 仓库 | 私有仓库包含多级分支名、中文路径及二进制文件。reader 切换分支、浏览并下载，无权用户直接请求相同地址 | 引用和字节内容正确，下载 tar 核对文件与摘要，越权读取返回 404 |
| Issue | reader 建单和回复，owner 指派、加标签、关闭再重开。另一会话使用旧 version 修改，并尝试改同仓 MR | 同键重试只有一条记录，旧版本返回 409 且保留草稿，reader 指派被拒，MR 不发生变更 |
| 通知 | 预置超过一页的通知，停在未满的末页，用另一账号通过 og 提及当前用户。点击来源后标记已读，再撤销仓库权限且不再新增事件 | 末页在下次轮询可见新记录，跳转到正确仓库，仅目标通知变为已读，撤权后下次刷新移除旧记录。缺失或 0 ID 不得清空未读 |
| 归档下载失败 | 模拟超额、撤权、客户端取消及慢速读取 | 资源计数恢复，页面不报告成功，响应中无追加 JSON，其他会话仍可正常读取 |
| 安全 | 注入脚本、伪造来源与上游地址、跨会话访问、混入策略或凭据事件 | 脚本未执行，写入被拒，未发起非配置目标请求，JSON 和 SSE 均无 detail，Issue 摘要和正文可读 |
| 代理与配额 | 配错 CA 或主机名，伪造转发头，触发各级限速。发起聚合请求并对照日志 | 错误证书不会建立连接。伪造来源无法绕过限流。超额返回 429 和 Retry-After，同次请求的 RPC 可用同一 ID 追踪且日志不含令牌 |

Playwright 在真实 OpenGit 进程上完成上述流程。建仓和 push 只作为 fixture setup，不计入 Web 页面能力。SSE 相关断言在 Phase 4 执行，附件校验失败在 Phase 5 验证。

### Phase 4 · 仓库 SSE

- 实现 repo-scoped `/api/repos/:owner/:name/events` 和对应的 `events/history`，事件 allowlist、heartbeat、abort、bounded queue、单 session admission、重连和快照恢复。
- 将事件接入仓库活动和 Issue 详情。首页与通知继续轮询，SSE 不可用时使用 `events/history`。

**验收**：按第六节的六项 SSE 验收执行，记录 OpenGit active streams、BFF admission、浏览器状态行和断线恢复日志。

### Phase 5 · P1 vertical slices

- 依次实施 MR/Review、Release/Download、Admin、组织权限。每个 slice 先冻结 endpoint、scope、分页、二进制和负向测试，再写页面。
- 为 Markdown、差异、Release notes、资产下载和 admin 统计复用已经验收的安全组件。

每组测试单独记录浏览器、接口和授权结果。

- MR 预置源分支与目标分支各自前进、多版本评审、超过 3 MiB 的跨页讨论和检查记录。按版本与 `og mr diff` 对照差异，验证分段合并、无快照和不可达提交的降级。
- Release 预置草稿、已发布版本和含斜杠的标签，验证不同角色可见性、附件摘要、下载文件名和中断处理。使用隔离测试数据触发末块之后的校验失败，确认 HTTP 流中断、页面未报告成功且名额已释放。
- Admin 比较管理员与普通账号访问相同接口的响应，验证独立分页、脱敏和撤权后的拒绝。
- 组织预置成员、团队与非成员，验证继承关系、协作者、分支规则和非成员拒绝。

### Phase 6 · 发布和回归

- 提供独立 Web Node 镜像、Compose 服务、单副本 Helm 选项、健康探针、`WEB_SESSION_KEY` Secret、OpenGit CA、反代 SSE 禁缓冲和超时配置。
- 验证升级、回滚、session 失效、证书轮换、Web 卷恢复和 OpenGit 原有 Git/gRPC/备份功能回归。
- 运行 TypeScript lint/typecheck/unit、Playwright、Rust BFF contract tests、SSE 长流和安全负向测试。
- 在桌面、窄屏、键盘、屏幕阅读器和 reduced-motion 条件下完成一次视觉与交互复核。

**验收**：生产构建、部署回读、健康、登录、P0 资源读写、repo SSE、退出、权限拒绝、回滚和既有 Rust 测试全部有证据。

## 八、验收矩阵

| 类别 | 检查 | 证据 |
|---|---|---|
| 契约 | proto 生成、endpoint allowlist、JSON 数字/bytes/分页、错误映射 | CI 生成 diff、schema 测试 |
| 会话 | token exchange、Cookie 属性、TTL、撤销、登出、失败限速 | BFF 集成测试和浏览器 storage/network |
| 安全 | CSRF、CSP、XSS、事件脱敏、SSRF、TLS CA/SNI、Health 脱敏 | 负向测试和响应头检查 |
| 资源 | 仓库、代码、archive、Issue、通知全路径 | Playwright + 真实 fixture |
| 实时 | repo 单流、重连、去重、epoch 重建、队列满、撤权 | active streams、BFF admission、浏览器日志 |
| 范围 | P0 功能不依赖 MR/Release/global SSE，Git push 只作 setup | fixture 脚本和页面断言 |
| 运维 | Web 镜像、单副本、Secret、健康、SSE 反代、升级回滚 | Compose/Helm 实例检查 |
| 回归 | Git 原生、gRPC 客户端、备份恢复无回归 | 现有 Rust 测试和新增 Web 测试 |
| 视觉 | 响应式、焦点、对比度、动效降级、文本可读 | 1440px/390px 截图与审查记录 |

## 实施时的检查顺序

- Phase 0 将本文的会话、接口、仓库推送和测试数据约定转成可执行契约或测试条目，再启动 Phase 1。
- 按单 Web 副本准备部署，提供 `WEB_SESSION_KEY`、OpenGit CA、hostname/SNI 和反代 SSE 配置。
- 只有在 P0 schema、CSRF、XSS、JSON/bytes、错误和二进制响应验收通过后，才在 Phase 3 接入真实数据。Phase 1 可先做无数据依赖的页面骨架。
