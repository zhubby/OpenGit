<!--
[INPUT]: web 目录、静态样例和本地 Chromium。
[OUTPUT]: 可操作的原型入口、截图、测试方法及能力边界。
[POS]: 前端开发和原型验收说明。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit Web 原型

独立的 React 19、Next.js App Router、shadcn/ui 和 Tailwind CSS 4 应用。页面采用英文，使用本地 Pixelify Sans 标题、IBM Plex Mono 正文、点阵背景和像素插图。开启系统的减少动态效果选项后，会关闭启动动画、事件高亮过渡和扫描线。

[工作区桌面版](preview/workspace-desktop.png) · [仓库总览](preview/repository-desktop.png) · [源码预览](preview/code-desktop.png) · [工作区手机版](preview/workspace-mobile.png) · [手机 Issue 列表](preview/issues-mobile.png) · [手机登录页](preview/login-mobile.png)

## 本地启动

已使用 Node.js 22 和 npm 10 验证。在仓库根目录运行以下命令。

```sh
cd web
npm ci
npm run dev -- --hostname 127.0.0.1 --port 3010
```

打开 [工作区](http://127.0.0.1:3010/) 即可操作。页面从本地样例读取数据，不需要 OpenGit 服务、数据库或个人令牌。

## 体验路径

| 页面 | 可以验证的操作 |
| --- | --- |
| [登录](http://127.0.0.1:3010/login) 和 [首次接入](http://127.0.0.1:3010/activate) | 显隐只读示例值，查看本机 og 操作说明，进入演示工作区 |
| [工作区](http://127.0.0.1:3010/) | 用 Ctrl K 或 ⌘ K 聚焦搜索，输入 `#42` 后回车打开 Issue，Esc 清空搜索 |
| [仓库列表](http://127.0.0.1:3010/repos) | 按名称、语言或描述过滤，切换排序和收藏，查看空结果并重置 |
| [仓库总览](http://127.0.0.1:3010/repos/alice/demo) | 收藏、关注、复制仓库链接，点击 Activity 区的 Replay 逐条回放四个示例事件，Stop 恢复完整列表 |
| [代码树](http://127.0.0.1:3010/repos/alice/demo/tree) | 逐级进入 `crates/core/src/activity.rs`，切换到 `fix/stream-retry`，对照文件内容和 OID，使用路径导航返回 |
| [Issue 列表](http://127.0.0.1:3010/repos/alice/demo/issues) 和 [详情](http://127.0.0.1:3010/repos/alice/demo/issues/42) | 筛选打开和关闭状态，查看说明与对应时间线。MR #43 不出现在 Issue 中 |
| [通知](http://127.0.0.1:3010/notifications) | 筛选未读，单条标记或跳到来源，核对工作区与顶栏计数 |

fixture 模式下收藏、关注和已读状态仅在当前工作区的客户端导航间保留，刷新后重置。未知仓库、分支、路径和 Issue 返回 404。fixture 模式不接收真实凭据，Issue 写操作与归档下载保持演示边界。remote 模式会通过 BFF 使用真实会话、仓库数据、Issue 评论和归档下载。

页面默认继续使用本地样例，方便视觉回归。设置 `OPENGIT_WEB_DATA_SOURCE=remote` 后，Node Route Handler 会提供真实 P0 BFF、会话存储、动态 gRPC 客户端和仓库 SSE。配置 `OPENGIT_GRPC_TARGET`、TLS/CA、`WEB_SESSION_KEY`、`WEB_SESSION_DB`、`WEB_ORIGIN` 和服务端可访问的 `OPENGIT_WEB_API_ORIGIN` 后，使用集成 smoke 验证真实上游。生产镜像和 Helm 发布入口见 [`../deploy/helm/opengit-web`](../deploy/helm/opengit-web)。

## 验证

在 `web/` 下运行。首次使用 Playwright 时需安装对应的 Chromium。

```sh
npx playwright install chromium
npm run typecheck
npm run lint
npm run build
npm test -- --workers=2
```

默认测试会使用生产构建，在 `127.0.0.1:3110` 临时启动并关闭服务。每个场景覆盖 1440 × 900 桌面视口以及 390 × 844、320 × 640 两种触控视口，包含跨仓资源、非法路径、重复分支参数、未读计数和减少动态效果等检查。手机项目使用 Chromium 视口模拟。

开发服务使用 `.next-dev/`，生产构建使用 `.next/`。已有本地开发服务时，可直接复跑相同用例。

```sh
OPENGIT_TEST_URL=http://127.0.0.1:3010 npm test -- --workers=2
```

## 真实 OpenGit BFF 集成 smoke

默认 Playwright 用例只验证 fixture 原型和未配置 upstream 时的安全边界。需要验收真实 gRPC BFF 时，先启动一个带有 OpenGit 私有配置的 Web 进程，再把其地址交给 Playwright。集成用例只读调用 `Health`、令牌会话、仓库列表和可选的仓库事件历史，不启动 OpenGit、不创建或修改资源。

```sh
OPENGIT_GRPC_TARGET=127.0.0.1:50051 \
OPENGIT_GRPC_TLS=true \
OPENGIT_GRPC_SERVER_NAME=localhost \
OPENGIT_GRPC_CA_FILE=../deploy/secrets/ca.crt \
OPENGIT_TEST_TOKEN='填入临时只读令牌' \
OPENGIT_TEST_REPO=owner/name \
OPENGIT_TEST_URL=http://127.0.0.1:3010 \
npm run test:integration
```

`OPENGIT_GRPC_TARGET` 和 `OPENGIT_TEST_TOKEN` 缺失时，集成套件会显示为跳过。启用 TLS 时，`OPENGIT_GRPC_SERVER_NAME` 必须匹配证书中的 DNS 名称。使用 IP 作为 `OPENGIT_GRPC_TARGET` 时也要单独设置它，不能把 IP 当作 TLS Server Name。生产环境禁止明文 gRPC。令牌通过进程环境传入，不会写入 Cookie、URL、断言输出或 BFF JSON。`OPENGIT_TEST_REPO` 省略时仍会运行健康、会话和仓库列表 smoke，仓库详情与事件历史用例会跳过。
