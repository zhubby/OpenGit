<!--
[INPUT]: OpenGit 的个人、组织和仓库名称空间，Web 页面、系统路径与搜索结果。
[OUTPUT]: GitHub 风格短路由的唯一正式地址、个人公开仓库、项目范围、组织详情设置、通知与成员的独立地址、合并请求与发布创建页、仓库管理、资源文件存储等系统配置分区与同名仓库、仓库分区导航顺序与设置入口、冲突处理、权限、编码和回归规则。
[POS]: 页面、导航、Web BFF 与 Rust 核心搜索链接共用的契约。
[PROTOCOL]: 修改路径时同步更新地址生成、解析、页面清单、目录地图和回归测试。
-->

# Web 正式路由规范

OpenGit Web 的个人、组织和仓库页面只使用 GitHub 风格短地址。打开 `/alice` 查看个人资料，打开 `/infra` 查看组织，打开 `/alice/demo` 进入仓库。拥有访问权限的用户直接获得页面，不经过别名或重定向。首页、搜索结果、通知、活动记录、表单成功后的导航和复制的页面链接遵循同一规则。

原页面前缀 `/users`、`/orgs`、`/repos` 及其子路径全部停用。旧书签需要手动更新。不要为旧地址注册页面、重写、重定向或兼容解析器。页面解析时旧路径返回 404，未登录的请求仍受登录门禁约束。

## 所有者与全局入口

| 页面 | 正式地址 |
| --- | --- |
| 登录后的个人工作台 | `/` |
| 个人公开资料或组织概览 | `/{owner}` |
| 本人及已加入组织的全部可见项目 | `/projects` |
| 指定所有者的开放项目、已关闭项目 | `/projects?owner={owner}`、`/projects?owner={owner}&closed=1` |
| 项目看板 | `/projects/{projectId}` |
| 组织设置 → 组织详情 | `/{owner}?tab=settings` |
| 组织设置 → 通知 | `/{owner}?tab=notifications` |
| 组织设置 → 成员 | `/{owner}?tab=members` |
| 仓库目录、星标仓库 | `/explore`、`/stars` |
| 新建、导入仓库 | `/new`、`/new/import` |
| 组织目录、新建组织 | `/organizations`、`/organizations/new` |
| 搜索、通知 | `/search`、`/notifications` |

用户和组织共用唯一名称空间。服务端根据当前会话和实际身份渲染个人资料或组织概览。个人资料页展示可见资料和该账号名下的公开仓库。仓库按更新时间倒序排列，排除组织仓库、其他账号的仓库和所有私有仓库。

本人资料和组织概览中的「项目」入口按所有者限定[项目列表](projects.md#从详情页进入项目)。`owner` 必须是本人或已加入组织的规范名称。缺省时查询全部可见项目，空值、重复参数或越权访问返回 404。`closed` 省略或为 `0` 时只列开放项目，为 `1` 时只列已关闭项目。看板按稳定 ID 读取，返回链接由实际归属和关闭状态生成。

新建组织后进入组织概览。「设置」默认打开「组织详情」。「组织详情」「通知」「成员」共用设置导航，各有独立地址，支持直接访问、刷新和浏览器前进后退。组织成员可查看这三个页面，只有组织所有者可以修改设置。在个人资料地址上使用组织设置参数、以非成员身份访问或传入未知或重复的 `tab` 时，页面返回 404。以 `infra` 组织为例，`/infra/settings`、`/infra/notifications` 和 `/infra/members` 仍留给同名仓库。

外部协作者只能看到已授权的组织仓库，没有项目、成员和设置入口。失去最后一个可见仓库的访问权限后，再次打开该组织页返回 404。无法读取个人资料时，须核实仓库的所有者类型，不能把停用账号当作组织。

## 仓库页面

仓库根路径为 `/{owner}/{repo}`。下表用 `/alice/demo` 表示仓库根路径，组织仓库沿用相同规则。

| 页面 | 正式地址示例 |
| --- | --- |
| 概览 | `/alice/demo` |
| 代码根目录、文件或子目录 | `/alice/demo/tree`、`/alice/demo/tree/src/main.rs?ref=main#L12` |
| 提交历史、提交详情 | `/alice/demo/commits`、`/alice/demo/commit/{oid}` |
| Issue 列表、新建、详情 | `/alice/demo/issues?state=closed`、`/alice/demo/issues/new`、`/alice/demo/issues/42` |
| MR 列表、新建、详情 | `/alice/demo/pulls`、`/alice/demo/pulls/new`、`/alice/demo/pulls/43` |
| 讨论区、主题 | `/alice/demo/forum`、`/alice/demo/forum/1` |
| Wiki 目录、页面 | `/alice/demo/wiki`、`/alice/demo/wiki/Guides/Setup` |
| Release 列表、新建、详情 | `/alice/demo/releases`、`/alice/demo/releases/new`、`/alice/demo/releases/v1.7.2` |
| Git 标签 | `/alice/demo/tags` |
| 代码统计 | `/alice/demo/stats` |
| 仓库设置、访问权限 | `/alice/demo/settings`、`/alice/demo/settings?tab=access` |
| Webhooks | `/alice/demo/settings?tab=webhooks` |

合并请求和发布从各自列表进入独立创建页。两个创建页仅在 remote 模式下开放，演示模式和已归档仓库均返回 404。新建合并请求的地址始终使用目标仓库。用户须能写入该仓库或其未归档的直接 Fork。创建发布仅对仓库维护者和仓库管理员开放。

「讨论区」和「Wiki」从各自列表展开新建表单。主题地址使用不带前导零的正整数 ID。Wiki 路径按斜线分段编码，删除页面后仍可通过原地址查看历史和恢复。

仓库一级导航中的「标签」位于「发布」与「代码统计」之间。拥有仓库读取权限的用户可在 `/{owner}/{repo}/tags` 查看 Git 标签。未归档仓库的维护者和仓库管理员还可在该页创建、移动和删除标签。旧地址 `/{owner}/{repo}/settings?tab=tags` 直接返回 404。

打开「仓库设置」时，维护者和仓库管理员默认进入「常规」，read、triage、write 角色仅可进入只读的「访问权限」。顶栏搜索的权限结果直接打开 `?tab=access`。独立的 `/{owner}/{repo}/access` 返回 404。

## 系统路径与同名资源

系统页面、接口、手册与静态文件优先。所有者或仓库路径与系统入口冲突时，给所有者段加一个 `~`。这个字符不属于 OpenGit 名称。仓库所有子页面沿用仓库根路径的写法。资源只有一种有效写法，多余的 `~` 返回 404。

- `api`、`docs`、`users`、`orgs`、`repos` 保留整棵路径树。例如名为 `repos` 的所有者使用 `/~repos`，其仓库使用 `/~repos/demo`。
- 单段页面保留 `login`、`register`、`activate`、`search`、`notifications`、`stars`、`explore`、`new`、`organizations`、`favicon.ico`、`ridge.svg`。例如搜索页为 `/search`，同名用户为 `/~search`，该用户的普通仓库为 `/search/demo`。
- 两段路径保留 `/new/import`、`/organizations/new`、已登记的账号和 Admin 页面，以及占用两段路径的品牌和许可文件。比如 `/admin` 仍是账号主页，`/admin/github-opengit` 仍是仓库，`/admin/health` 属于后台，仓库 `admin/health` 使用 `/~admin/health`。`/admin/repositories` 进入[仓库管理](auth.md#仓库管理)，同名仓库使用 `/~admin/repositories`。`/admin/settings` 是系统配置，`section=registration`、`section=mail`、`section=object-storage` 和 `section=deployment` 分别打开注册策略、系统邮箱、[资源文件存储](upkeep.md#资源文件存储)和[部署配置](upkeep.md#部署配置)。仓库 `admin/settings` 使用 `/~admin/settings`。系统邮箱只在系统配置中提供，`/admin/mail` 按普通仓库路径解析，不再跳转。完整清单见[路径生成与解析](../web/lib/resource-routes.ts)。

发布标签单独处理。`/alice/demo/releases/new` 保留给创建页，Git 标签恰为 `new` 的发布详情使用 `/alice/demo/releases/~new`。带斜线的标签 `new/test` 仍使用 `/alice/demo/releases/new/test`。转义只影响页面地址，Git 标签本身保持原值。

## 参数与协议边界

- `owner` 和 `repo` 各占一段，长度 1 至 80 个字符，首字符为小写英文字母或数字，其余可包含小写英文字母、数字、连字符、下划线和点。禁止连续的点、末尾的点和非规范大小写。
- 仓库相对路径与 Release 标签以斜线分段，逐段编码。拒绝空段、`.`、`..`、反斜线、控制字符和段内解码出的斜线。标签 `release/web-v1` 对应 `/alice/demo/releases/release/web-v1`。页面直接按原始标签查找，绝不尝试解码旧的 Base64url 键。
- 分支和提交上下文使用查询参数，源码行号使用片段，例如 `?ref=fix%2Fstream-retry#L2`。提交 ID 为 40 位小写十六进制字符。Issue 和 MR 编号为无前导零的十进制正整数，最大为 `9223372036854775807`。
- `/api/users`、`/api/orgs`、`/api/repos` 等接口路径保持原有契约，发布和附件接口继续使用 Base64url 键。Git HTTP(S)、SSH、gRPC 和实际仓库标识保持不变，均不添加页面转义符。

## 新增页面与回归

1. 在 App Router 注册正式页面，检查与所有者、仓库及静态资源的冲突。同步更新 Web 路径生成与解析及 [Rust 搜索链接](../crates/core/src/resource_search.rs)。
2. 在[双语路由清单](../web/tests/helpers/i18n-routes.ts)登记代表性地址，更新本规范、Web 使用说明和目录地图。
3. 用[路径测试](../web/tests/resource-routes.spec.ts)验证名称往返、冲突和编码，用[页面测试](../web/tests/canonical-routes.spec.ts)验证短地址直接返回 200、旧页面无跳转返回 404，检查导航、标题、语言和窄屏布局。
4. 在隔离的真实实例验证个人与组织身份、同名仓库、外部协作者、撤权、创建后的跳转、搜索、通知、发布标签 `new` 和 `new/test` 的详情与附件。
