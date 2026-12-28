<!--
[INPUT]: OpenGit Web App Router 页面、参数约束和站内链接。
[OUTPUT]: Web 正式 canonical 路由、仓库设置标签、编码规则和回归要求。
[POS]: 路由设计与实现的共同契约，不提供旧地址兼容层。
[PROTOCOL]: 新增或修改页面路由时同步更新本文件、Web 路由清单和回归测试。
-->

# Web 正式路由规范

OpenGit Web 只使用本文件列出的 canonical 路由。页面链接、搜索结果、活动记录、表单提交后的跳转和浏览器书签都必须生成 canonical 路径。

旧的 GitHub 风格短路径不再注册。`/{login}`、`/{org}`、`/{owner}/{repo}` 以及它们的深层形式不会重定向，直接返回 404。Web 不保留短路径兼容 catch-all，也不把短路径提升为 canonical。

## 路由命名

| 资源 | canonical 路径 |
| --- | --- |
| 个人资料 | `/users/{login}` |
| 组织目录 | `/orgs` |
| 新建组织 | `/orgs/new` |
| 组织概览 | `/orgs/{org}` |
| 组织成员 | `/orgs/{org}/members` |
| 组织设置 | `/orgs/{org}/settings` |
| 仓库目录 | `/repos` |
| 新建仓库 | `/repos/new` |
| 导入仓库 | `/repos/import` |
| 仓库概览 | `/repos/{owner}/{repo}` |
| 代码目录 | `/repos/{owner}/{repo}/tree` 或 `/repos/{owner}/{repo}/tree/{path}` |
| 提交历史 | `/repos/{owner}/{repo}/commits` |
| 提交详情 | `/repos/{owner}/{repo}/commit/{oid}` |
| 代码统计 | `/repos/{owner}/{repo}/stats` |
| Issue 列表 | `/repos/{owner}/{repo}/issues` |
| 新建 Issue | `/repos/{owner}/{repo}/issues/new` |
| Issue 详情 | `/repos/{owner}/{repo}/issues/{number}` |
| MR 列表 | `/repos/{owner}/{repo}/pulls` |
| MR 详情 | `/repos/{owner}/{repo}/pulls/{number}` |
| Release 列表 | `/repos/{owner}/{repo}/releases` |
| Release 详情 | `/repos/{owner}/{repo}/releases/{tagKey}` |
| 仓库设置 | `/repos/{owner}/{repo}/settings` |
| 仓库设置 → 访问权限 | `/repos/{owner}/{repo}/settings?tab=access` |

全局页面继续使用 `/`、`/login`、`/register`、`/activate`、`/search`、`/notifications`、`/stars`、`/account/*`、`/admin/*` 和 `/docs/*`。这些路径是独立命名空间，不能被资源别名覆盖。

## 参数规则

- `login`、`org`、`owner` 和 `repo` 各占一个 URL 路径段。生成链接时使用 URL 编码，禁止拼接未编码的斜线。
- `path` 按仓库相对路径分段编码。`.`、`..`、反斜线和空路径段无效。
- Issue 和 MR 的 `number` 使用无前导零的十进制正整数，最大为 `9223372036854775807`。无效编号在详情页直接返回 404，已登录的 MR 接口请求返回 400。
- `oid` 必须是 40 位小写十六进制提交 ID。
- `tagKey` 使用 `releaseRouteKey` 生成的无填充 Base64url 字符串。Release 标签本身可以包含斜线，浏览器地址使用 `tagKey` 保持单段路径。
- 查询参数只属于对应 canonical 页面。示例包括 Issue 状态筛选 `?state=closed`、仓库设置标签 `?tab=webhooks`、代码引用 `?ref=main` 和保存的行号片段。

## 解析和错误行为

显式页面路由优先由 Next.js App Router 文件提供。资源不存在、参数不符合规则或路径未登记时返回应用 404。canonical 页面不经过 301、302 或 308 中转。个人和组织命名空间严格分离，同名个人不会使 `/orgs/{org}` 回退或跳转到 `/users/{login}`。

仓库标题根据已授权仓库的实际所有者类型生成个人或组织链接。组织成员可以打开完整概览。非成员仅在有可见组织仓库时才能打开该组织页，页面只列出其可见仓库，不提供成员或设置入口。最后一个可见仓库的权限撤销后，非成员再次访问该组织页返回 404。

仓库一级导航只保留「仓库设置」入口。维护者和仓库管理员默认打开「常规」，read、triage、write 角色直接进入只读的「访问权限」标签，访问其他设置返回 404。顶栏搜索的权限结果直达 `?tab=access`。旧页面 `/repos/{owner}/{repo}/access` 已移除，直接返回 404。权限接口仍使用 `/api/repos/{owner}/{repo}/access` 及其子路径。

新增页面时必须同时完成以下事项

1. 在 `web/app/` 下创建正式页面路径。
2. 在 `web/tests/helpers/i18n-routes.ts` 登记代表性 canonical 路径。
3. 在对应的 Playwright 回归中验证最终 URL、标题、语言和窄屏布局。
4. 更新本文件和 `web/AGENTS.md` 的页面地图。
5. 确认站内链接、搜索结果和活动投影全部使用 canonical 路径。

## 回归边界

`web/tests/canonical-routes.spec.ts` 验证个人、组织、仓库、代码统计和仓库设置的访问权限标签可以直接访问，并确认旧权限页及已废弃的短路径保持 404。`web/tests/i18n.spec.ts` 验证所有登记页面的双语首屏和 metadata。任何新增的短路径重定向都属于路由回归失败。
