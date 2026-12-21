# Task Plan: OpenGit Web 前端设计与实施规划

## Goal
在现有 OpenGit gRPC 架构上规划一套 React、Next.js、shadcn/ui、Tailwind CSS 前端，并明确复古终端视觉、BFF 契约、SSE 实时交互、部署和验收路径。

## Phases
- [x] Phase 1: 读取仓库地图、产品规划、技术设计、协议与前端设计规范
- [x] Phase 2: 审查现有后端接口、事件流、前端空白和产品边界
- [x] Phase 3: 形成技术架构、页面信息架构、视觉系统、契约和 SSE 方案
- [x] Phase 4: 写入交付计划、研究笔记和项目地图更新
- [x] Phase 5 修订计划中的 P0/P1 缺陷并核对现行 RPC
- [ ] 实施计划 Phase 0 至 5，生成契约、完成 Web 页面和 BFF
- [ ] Phase 6: 运行浏览器、契约、实时重连、部署和无障碍验收

## Key Questions
1. 浏览器如何消费当前只有 gRPC 的管理接口并保护 Bearer token？
2. 如何利用已有 Subscribe 流，同时避免每个页面占用一个长连接？
3. 如何让复古点阵视觉保持可读、可访问、可响应？
4. proto、生成的 TypeScript、ts-rs 和 BFF JSON 如何避免双重真源？
5. 当前产品文档中的“无界面、仅 gRPC”边界如何在前端立项时同步修订？

## Decisions Made
- 新增独立 `web/` Next.js App Router 应用，浏览器只访问同源 HTTP 和 SSE。
- Next Node BFF 通过 `ts-proto` 生成的 `@grpc/grpc-js` 客户端访问 OpenGit，不让浏览器直接连接 gRPC。
- Protobuf 继续作为领域契约唯一来源。TypeScript 客户端和类型从 proto 生成。
- `ts-rs` 只用于无法合理放入 proto 的 Rust 专属 Web DTO，不能与 proto 共同声明同一领域对象。
- P0 仅采用仓库范围 SSE，在同一仓库 layout 内复用连接，首页和通知使用轮询。
- Web 使用已有完整个人令牌，经 `Profile`、`ListTokens` 校验后由服务端加密保存。首次激活和接受邀请由 og 完成。Cookie 使用 HttpOnly、Secure、SameSite，不放 localStorage。
- 复古风格采用深色终端基底、磷光绿主色、琥珀状态色、点阵和扫描线细节，正文保持高可读等宽字体。

## Errors Encountered
- 当前仓库没有 React、Next.js、Tailwind、shadcn 或 Web API。该事实已记录在交付计划，实施需从 `web/` 脚手架开始。
- 当前 HTTP crate 只提供 Git Smart HTTP 和 LFS。SSE 必须由 Next BFF 新增同源 Route Handler 承载。
- 产品文档仍写明“无界面、仅 gRPC、首版不要求网关”。前端实施前必须同步更新产品、架构、README、部署和目录地图。

## Status
第 3 版计划已修订 3 项 P0、6 项 P1，静态核对了 35 个 HTTP 方法与路径组合和 42 个 RPC。契约生成、Web 代码、浏览器与部署验收留在实施阶段。

## Review Findings
- [x] 修复全局 SSE 与 repo-scoped Subscribe 的不一致
- [x] 定义 Web 登录/token exchange，不能假设 Login RPC 已存在
- [x] 固定 BFF endpoint allowlist、session、CSRF、JSON/bytes/pagination 和下载契约
- [x] 缩小 P0 vertical slice，补齐 fixtures 和浏览器断言
