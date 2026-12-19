<!--
[INPUT]: web 目录、静态样例、真实 OpenGit 测试实例和本地 Chromium。
[OUTPUT]: 原型入口、真实集成测试配置、隔离仓库约定及能力边界。
[POS]: 前端开发、原型回归和真实 P0 验收说明。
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

页面默认继续使用本地样例，方便视觉回归。设置 `OPENGIT_WEB_DATA_SOURCE=remote` 后，Node Route Handler 会提供真实 P0 BFF、会话存储、动态 gRPC 客户端和仓库 SSE。配置 `OPENGIT_GRPC_TARGET`、TLS/CA、`WEB_SESSION_KEY`、`WEB_SESSION_DB`、`WEB_ORIGIN` 和服务端可访问的 `OPENGIT_WEB_API_ORIGIN` 后，使用下文真实集成套件验证上游。生产镜像和 Helm 发布入口见 [`../deploy/helm/opengit-web`](../deploy/helm/opengit-web)。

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

## 真实 OpenGit BFF 集成验收

默认 Playwright 用例验证 fixture 原型和未配置 upstream 时的安全边界。完整真实套件另行执行九项 API 与浏览器验收，覆盖健康、会话、仓库与事件历史、Issue、子目录、多级分支、中文路径、归档逐字节比较、评论与幂等、CSRF 拒绝、退出重登，以及真实 SSE 收到评论事件和登出后结束流。

### 一键创建临时实例

在 `web/` 下运行。需要 Rust、Node.js、OpenSSL、tar 与已安装的 Playwright Chromium。

```sh
npm run test:integration:local
```

入口默认先执行 `cargo build --locked --release --bins` 和 Web 生产构建，再创建独立 SQLite OpenGit、CA/证书、临时管理员和一小时有效的个人令牌，准备 `alice/web-p0`、两个分支和 Issue #1。生产 Next.js 通过仅监听回环地址的 HTTPS 反代提供入口，保留 Secure Cookie。gRPC 校验临时 CA 与 `localhost` 主机名，Chromium 仅在本次临时 Web 证书验收中允许未受系统信任的证书。

已有与当前源码一致的 Rust release 和 Web 生产构建时，可以使用 `npm run test:integration:local -- --skip-build`。无论成功还是失败，入口都会尝试撤销测试令牌、停止自有进程并删除临时配置、凭据和数据，不读取已有 `og` 登录配置。脱敏日志、Playwright JSON 和清理状态保存到忽略提交的 `playwright-report/integration-local-<timestamp>/`，以 `summary.json` 回读九项全部通过、零跳过与清理结果。测试失败、flaky 或清理异常都会返回非零退出码，撤销或清理异常另记入 `cleanupErrors`。

### 连接已有隔离实例

Web 进程必须设置 `OPENGIT_WEB_DATA_SOURCE=remote`、对外 `WEB_ORIGIN` 和服务端可访问的 `OPENGIT_WEB_API_ORIGIN`。生产构建可以使用 HTTPS 反代提供 Web 入口，保留生产 Secure Cookie。Web 和测试进程都需要 OpenGit gRPC/TLS 配置。测试令牌通过权限为 `0600` 的文件读取。它必须是无 scope、无仓库限制、角色上限为 5 的非 service 个人令牌，用户自身的仓库角色仍由 OpenGit 检查。

```sh
OPENGIT_GRPC_TARGET=127.0.0.1:50051 \
OPENGIT_GRPC_TLS=true \
OPENGIT_GRPC_SERVER_NAME=localhost \
OPENGIT_GRPC_CA_FILE=../deploy/secrets/ca.crt \
OPENGIT_TEST_TOKEN_FILE=/private/test/web.token \
OPENGIT_TEST_REPO=owner/name \
OPENGIT_TEST_URL=https://localhost:3010 \
OPENGIT_TEST_ALLOW_WRITES=1 \
OPENGIT_TEST_REQUIRE_LIVE=1 \
npm run test:integration
```

完整验收只针对可丢弃的临时仓库。用 `og` 和标准 Git 准备以下数据，再设置 `OPENGIT_TEST_ALLOW_WRITES=1`。

| Fixture | 内容 |
| --- | --- |
| 默认分支 `main` | `README.md`，`src/example.txt` 包含 `main branch content`，`docs/中文说明.md` 包含 `真实 OpenGit 中文路径` |
| 第二分支 `feature/web-p0` | 保留中文文件，`src/example.txt` 改为 `feature branch content` |
| Issue #1 | 一个打开的 Issue，供浏览器与 API 评论写入和回读 |

可用 `OPENGIT_TEST_MAIN_REF`、`OPENGIT_TEST_ALTERNATE_REF`、`OPENGIT_TEST_ISSUE_NUMBER` 指定 fixture 的引用名和 Issue 编号。完整验收运行桌面项目共九项测试。`OPENGIT_TEST_REQUIRE_LIVE=1` 会在缺少上游、令牌、仓库或写入许可时直接失败，防止把跳过当成通过。

普通 fixture 回归无需真实实例，未配置上游和令牌时会跳过 live 套件。保留只读 smoke 时可省略 `OPENGIT_TEST_ALLOW_WRITES` 与 `OPENGIT_TEST_REQUIRE_LIVE`，需要专用 fixture 的代码、归档和写入场景会跳过。`OPENGIT_TEST_TOKEN` 仍可作为环境变量输入，但推荐令牌文件，避免将凭据放入命令历史。测试不会把个人令牌写入 Cookie、URL 或 BFF JSON，响应断言也不输出令牌值。

启用 TLS 时，`OPENGIT_GRPC_SERVER_NAME` 必须匹配证书中的 DNS 名称。使用 IP 作为 target 时仍应单独设置 DNS Server Name。生产环境禁止明文 gRPC。连接已有实例时，测试结束后需撤销临时 token，关闭隔离进程，并删除凭据和测试数据。一键入口自动执行这些步骤。本地验收只覆盖单用户、SQLite、单 Web 副本与基本 SSE，reader/outsider 权限矩阵、通知持久化和轮询、SSE 断线恢复/撤权/压力、生产反代和集群部署仍需单独验收。
