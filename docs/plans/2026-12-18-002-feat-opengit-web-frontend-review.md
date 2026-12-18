---
title: "review: OpenGit 复古终端 Web 前端计划缺陷审查"
type: review
status: complete
date: 2026-12-18
---

<!--
[INPUT]: OpenGit Web 前端实施计划、当前 proto、事件实现、部署和兼容说明。
[OUTPUT]: 原始缺陷、证据、第 3 版修订对照、静态复核与实施验收门槛。
[POS]: 前端实施前的计划审查记录。只审查计划，不代表实现已通过。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit Web 前端计划审查

## 结论

原计划不能直接进入 Phase 1。修订版已处理本报告列出的 P0 和 P1 计划缺陷，见 [实施计划](2026-12-18-002-feat-opengit-web-frontend-plan.md)。修订后的计划仍需在实施阶段通过真实代码和浏览器验收，文档修订不等于功能已实现。

修订采用仓库范围 SSE、通知轮询、已有个人令牌换取 Web session、单 Web 副本、显式 BFF allowlist、逐 endpoint JSON/分页/二进制契约和固定 P0 fixtures。全局事件订阅、MR/Release 写入、多 Web 副本和多 tab 共享被移到后续阶段。

## 第 3 版修订对照

下表记录计划已明确的处理方式。后文保留原始缺陷和当时的行号，当前实施以修订后的计划为准。

| 编号 | 修订结果 | 实施时复测 |
|---|---|---|
| P0-1 | 第六节限定单仓 SSE，首页和通知采用轮询，历史查询补齐事件 | 断线、恢复、撤权、第二个标签页和流名额耗尽 |
| P0-2 | 第三节使用 `Profile` 和 `ListTokens` 的成功状态验证完整个人凭据。首次激活及接受邀请由 og 保管凭证 | 服务令牌、受限令牌被拒，退出后仍可重新登录 |
| P0-3 | 第二节逐项列出路由、RPC 和授权，单副本使用服务端会话，区分 Issue 与 MR | 未知方法、跨仓、类型混用和普通账号访问管理接口被拒 |
| P1-1 | 第二节按资源规定输入、响应、分页、整数、二进制、错误和幂等键 | 最大整数、空页、跨页评审、共同祖先差异、同键不同请求 |
| P1-2 | 归档及附件分别处理，约定 MIME、文件名、背压、取消、配额和中途失败 | 检查文件内容、响应截断和占用名额回收 |
| P1-3 | 第六节明确 SQLite 游标键、过期、清理和重启策略。第二节固定事件摘要 | 跨用户重放无泄露，重复不丢失未确认事件，敏感详情不出现在 JSON 或 SSE |
| P1-4 | 第三节规定 CSRF、Origin、CSP、文本转义、Markdown 和下载响应 | 伪造来源、危险协议、恶意文件名 |
| P1-5 | 第一至三节固定私有 TLS 配置、请求追踪和各级限额，第六节规定流预算 | 私有配置不可覆盖，代理后限速和请求关联可核查 |
| P1-6 | 第五、七节区分 P0 写入、P1 只读、fixture 和浏览器断言 | 用 og/Git 预置数据，验证不同角色、通知跨页与撤权后刷新 |

### 静态复核范围

- 方案共列 35 个不同的 HTTP 方法与路径组合。P0 的 23 项对应目录示意中的 21 个 Route Handler 路径，P1 的 12 项全部只读。42 个不同 RPC 的输入、输出和流类型与 [协议](../../proto/opengit.proto) 及 [Rust 实现](../../crates/core/src/rpc.rs) 一致。
- [通知查询](../../crates/core/src/activity.rs) 只返回游标之后仍可见的事件。轮询重取当前页，才能在没有新事件时移除已撤权仓库的旧通知。[og 的 MR 差异查询](../../crates/cli/src/items.rs) 使用版本的共同祖先和源提交，目标分支前进时也按此规则复测。
- 本次仅检查设计、接口映射、示例和文档链接。实际登录、流恢复、权限拒绝及浏览器交互由实施阶段验证。

## 原始 P0 阻塞项

### P0-1 全局 SSE 与现有 Subscribe 契约不兼容

**位置**：计划第 30-32、109、200、220、234-246、286-290 行。

**证据**：`proto/opengit.proto:560-565` 的 `EventQuery` 只有 `repo`、`after`、`limit`、`epoch`。`crates/core/src/activity.rs:61-66` 的 `list_events` 直接调用 `c.repo(&x.repo, 1)`，空 repo 不能表示“当前用户全部可见仓库”。已有 `Subscribe` 还会占用全局 8 个 stream permit。

**后果**：计划中的首页全局活动、全局通知实时未读数、单条 `/api/events` 无法由现有服务实现。把 `repo` 留空会失败，把所有仓库聚合成多个 Subscribe 又会快速耗尽 8 个流名额。当前“一个应用级连接”只解决同一个 tab 的复用，解决不了跨仓库语义和多用户容量。

**最小修复路径，二选一**：

1. P0 将实时范围缩到当前仓库。首页和通知先用带明确轮询间隔的 `ListNotifications`，仓库页使用该仓库的 `Subscribe`。
2. 在 Phase 0 增加后端能力设计和实现。定义全局事件查询的授权过滤、事件脱敏、游标绑定、fan-out、每实例/每用户连接预算、撤权和 `OUT_OF_RANGE` 处理，完成后再启用全局 SSE。

计划必须在页面表和 SSE 验收中明确选中的路径。不能继续以“默认当前用户可见事件”描述未定义的 RPC 语义。

### P0-2 登录流程没有对应 RPC

**位置**：计划第 21、141、199、218、278、282 行。

**证据**：`proto/opengit.proto:20-24` 只有 `Health`、`Activate`、`Invite`、`AcceptInvite`、`Profile`。没有 Login 或 token exchange RPC。`docs/cli.md` 的登录是本地把已有 token 写入 og 凭证文件，不能直接搬到浏览器。

**后果**：`/login` 没有可调用的后端行为。若让用户输入个人 token，BFF 需要定义一次性换取会话、验证、撤销、失败限速和 token 生命周期。若新增 Login RPC，则涉及协议版本和服务端实现，不能藏在 Phase 2 的 BFF 工作里。

**采用的修复方案**见实施计划第三节。`crates/core/src/identity.rs` 中只读 Profile 不调用 `unrestricted()`，ListTokens 会执行该检查。BFF 只使用调用结果，丢弃列表。激活和邀请返回的一次性凭证由 og 保存，避免 Web 会话过期后用户无法重新登录。

### P0-3 泛化 BFF 和授权边界不够具体

**位置**：计划第 44、76-78、108、141-146、218-221 行。

**问题**：目录里的 `api/*/route.ts` 和“有限的资源聚合”没有列出 endpoint 到 RPC 的 allowlist。`(admin)` 路由组只是文件分组，不提供服务端授权。Cookie 也在“签名或加密 Cookie”之间未决。

**后果**：实现者可能做出任意 RPC 转发器，导致用户控制方法名、目标仓库、元数据或 gRPC target。管理员页面可能只在 UI 隐藏而没有后端门禁。Cookie 方案可能把长期 Bearer token 当作浏览器会话，扩大 XSS、撤销和轮换影响。

**修复**：Phase 0 固定显式路由表，每个 endpoint 写明请求 schema、允许的 RPC、所需 scope、是否写操作、是否接受 idempotency key、分页/二进制编码和错误映射。所有 admin handler 在服务端调用授权检查。P0 选用 server-side opaque session，Web 进程只持有受限会话映射或安全的共享 session store。BFF target、CA、SNI 和认证 metadata 必须只来自受信配置，拒绝用户输入覆盖。

## 原始 P1 契约缺口

### P1-1 JSON 编码和分页语义未定义

`ApiSuccess.meta.nextCursor` 不能概括现有协议。`Repository.cursor`、`Filter.after`、`Page.after`、`Inbox.after`、`EventQuery.after` 和 `ReviewHistory` 的 `next/next_cursor` 语义不同。`int64`、`uint64` 和 `bytes` 的 JSON 表示也没有规定，JavaScript number 可能丢失精度，`CodeData.data` 和 `Chunk.data` 不能直接按普通 JSON 处理。

**修复**：每个 BFF endpoint 定义独立响应 schema和分页类型。整数统一字符串或安全整数约束，bytes 使用下载流、Base64 或明确的二进制响应。契约测试覆盖最大 ID、空页、截断、游标过期和二进制内容。

### P1-2 下载、归档和上传没有落地路由

P0 页面使用 `Archive` 和 `Download`，但 BFF 路由只列 JSON 和 SSE。缺少文件名来源、Content-Type、Content-Disposition、范围请求、取消、错误状态、权限和流名额策略。若上传 Release 在 P0 之外，也要明确排除，避免只实现页面显示。

**修复**：给每条二进制 RPC 单独定义 Route Handler 和响应头，默认 `attachment`、安全文件名、固定 MIME allowlist、流式 backpressure、取消和最大响应预算。测试无权、过期资产、客户端中断和磁盘/流配额失败。

### P1-3 SSE 游标和事件内容绑定不足

计划只写 `Last-Event-ID`、epoch 和去重，没有规定它们必须绑定到用户、repo 过滤、查询版本和会话。`Event.detail` 可能携带策略、邀请登录名或令牌相关内部信息，不能直接透传。

**修复**：服务端或 BFF 为游标签名/绑定身份和过滤条件。事件输出采用字段 allowlist 和最小化 envelope。队列满时发送 `resync_required` 后关闭，设置重连上限、heartbeat、连接空闲超时和每用户/每实例预算。

### P1-4 CSRF、XSS 和下载安全只有原则描述

计划第 146 行只说“SameSite、Origin 检查和写请求 token，具体取决于部署”。Issue、评论、Release notes、Wiki、代码内容和事件详情的渲染安全也未定义。

**修复**：在 Phase 0 固定写请求拒绝规则、可信 Origin 配置、CSRF token 生成和负向测试。明确 Markdown/HTML sanitizer、CSP、URL scheme allowlist、代码文本转义、下载 MIME 和 `Content-Disposition`。

### P1-5 请求 ID、限流和多实例部署没有可执行定义

计划要求返回 request ID，但没有说明 BFF 如何生成、如何传给 gRPC、后端是否回显或日志关联。后端按 peer IP 限流，统一 BFF 后会看到同一 BFF 地址。多实例 session 仍被推迟，同时计划又写“单机也可以 Compose 一起启动”。

**修复**：定义 BFF request ID 的生成与回传、日志字段和 gRPC metadata。增加 BFF 每会话、每用户、全局和 SSE admission limit。P0 明确单 Web 副本约束，或先提供共享 session/key store。定义 gRPC CA、hostname/SNI、证书轮换和生产禁止 plaintext。

### P1-6 P0 范围和验收路径混合过多

计划第 195-207 行的页面表包含多个 M2/M3 能力，第 282 行却要求一次完成建仓、推送、建 MR、合并、发布、通知和管理员路径。页面 RPC 表没有 `CreateRepository`，也没有 Git 推送页面或受支持的 Git 接入路径。

**后果**：无法判断“页面已完成”还是“后端/CLI 已完成”。Issue、MR、Release 页面可能只有读取能力，验收却要求完整写入流程。

**修复**：把 P0 拆成可验证 vertical slices。推荐先交付登录会话、仓库/代码只读、Issue 读写、通知轮询。MR/Release 写入、管理员操作、全局 SSE 后置到后端契约稳定后。每个 slice 写明 fixture、角色、预置仓库、操作步骤、页面断言、gRPC 事件注入和负向断言。

## P2 规划问题

1. Phase 1 在生成器、BFF endpoint allowlist、认证和 SSE 语义冻结前开始页面开发，返工风险高。应把契约冻结和最小 BFF vertical slice 放到基础视觉之后或并行，但页面数据模型必须先冻结。
2. 计划声明“生成 TypeScript gRPC client”，但没有选择 browser/server 兼容的生成器和运行时。P0 需要在 Phase 0 锁定具体 generator、Node transport、proto import 构建方式和 CI 命令。
3. 部署验收只列 Compose/Helm 实例检查，没有 Web 镜像、离线包、健康探针、升级回滚、SSE 反代缓冲和 Cookie 域配置的具体步骤。
4. `Health` 返回版本、数据库和 schema 字段。若浏览器匿名读取，应定义脱敏字段和只在认证后显示的管理员数据。
5. 应明确前端不执行 Git push。仓库初始创建、推送和分支保护依赖 `og`/Git 接入，页面验收应把它们作为 fixture/setup，而不是暗示 Web 完成推送。

## 建议的重新评审门槛

计划修订后，至少满足以下条件再开始 Phase 1：

- 登录或 token exchange 有真实 RPC/HTTP 契约和负向测试。
- SSE 选择仓库范围或新增全局事件能力，并给出连接预算和权限语义。
- BFF endpoint→RPC→scope allowlist 已列出，禁止泛 RPC 代理。
- JSON 的整数、bytes、分页、错误和二进制下载规则已冻结。
- CSRF、XSS、CSP、事件脱敏、TLS CA/SNI、限流和 SSRF 防护已形成验收项。
- P0 页面切片、fixtures、角色、前置数据和浏览器断言已定义。
- Web 部署方式、单/多实例 session、健康检查和 SSE 反代配置已选定。
