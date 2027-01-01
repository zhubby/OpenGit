<!--
[INPUT]: web 目录、静态样例、真实 OpenGit 多用户临时实例和本地 Chromium、Firefox、WebKit。
[OUTPUT]: 双语词典与源码检查、部署配置与重启、系统限额、候选程序选择、注册策略、补发邮箱验证、密码找回、TOTP、失败恢复与双库键盘验收、项目续页、建仓幂等与请求标识、GitHub 风格短路由、字体缓存、个人主页固定双栏与近期活动、顶栏分组搜索、多仓保存查询和刷新续读、代码与符号搜索、星标仓库、仓库标题和分区导航、合并请求与发布独立创建页、双语讨论区与 Wiki 版本预览、独立 Git 标签页、仓库概览与 README 渲染、独立代码统计标签页、源码高亮、提交历史与差异、克隆地址与分支归档、组织概览与像素建筑图标、组织设置分栏、独立通知页、成员检索与角色下拉交互、顶部即时通知、单栏全宽收件箱、导航反馈与 React Bits 动效、个人资料与公开仓库列表、随机头像、界面偏好与邮件通知、个人 SSH 公钥、个人访问令牌弹窗、账号邮箱、密码与会话期限、设置读取重试与健康刷新、仓库设置分栏、访问权限与 Webhook、分类型代码托管凭证、自建 GitLab HTTP 直接导入、预检确认和任务恢复、登录用户文档、系统邮箱分区与测试邮件、运维弹窗、管理列表分页、组织和项目管理、用户管理与健康审计、议题富文本与标签管理、真实协作工作流、验收入口、Web 性能基线与退化检查、探针、SSE 共享、进程连接上限、长测、故障和清理边界。
[POS]: 前端开发、原型回归与真实验收说明，区分当前要求和此前阶段结果。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit Web

独立的 React 19、Next.js App Router、shadcn/ui 和 Tailwind CSS 4 应用。界面支持简体中文和英语，默认跟随浏览器语言。使用本地 Fusion Pixel 12px 比例字库显示界面，同系列等宽字库显示代码，按需加载字体分片，等待下载时先显示系统字体。保留点阵背景和像素插图。开启系统的减少动态效果选项后，会关闭启动动画、事件高亮过渡和扫描线。

站内页面跳转等待超过 90 毫秒时，顶部会亮起一条绿色光带。光带的长度仅用于提示仍在加载，页面切换完成后收起。它不占用布局空间，也不阻挡点击。开启减少动态效果时显示静态细条。

[个人主页桌面版](preview/home-desktop.png) · [仓库总览桌面版](preview/repository-desktop.png) · [仓库总览手机版](preview/repository-mobile.png) · [源码预览](preview/code-desktop.png) · [个人主页手机版](preview/home-mobile.png) · [手机 Issue 列表](preview/issues-mobile.png) · [手机登录页](preview/login-mobile.png)

## 文档

从源码根目录运行 `mdbook build` 和 `python3 packaging/check-mdbook.py`，再构建 Web 镜像或运行完整 TLS 验收。开发时默认读取 `target/mdbook`，独立运行时可用 `OPENGIT_HANDBOOK_DIR` 指向构建产物。镜像内使用 `/app/handbook`。登录后从头像菜单点击「个人设置」下方的「文档」即可打开 `/docs/index.html`。所有已登录用户均可阅读，包括集群部署记录。章节、搜索索引和静态资源逐次核验登录身份，禁止共享缓存。

## React Bits 动效

进入个人主页时，山景中的星光从夕阳上方散开，流星划过一次。鼠标经过个人活动统计时，卡片边缘和背景会随指针亮起。触屏上保留静态卡片。仓库星标保存成功后，星形图标周围会闪出金色像素。取消星标和写入失败时不播放。

登录方式和仓库设置的标签切换共用 190 毫秒的淡入效果，表单保持挂载。系统开启「减少动态效果」时，以上动效均停用，当前标签和星标状态仍可辨认。

[本地组件](components/react-bits/)依据 [React Bits 的 TypeScript 源码](https://github.com/DavidHDev/react-bits/tree/eb662562d78650b5515a3101fc6ad55164a9f48c/src/ts-default)适配。PixelCard 的距离延时用于原有山景插图，SpotlightCard 只计算当前卡片内的光源坐标，ClickSpark 使用星形图标中心作为起点，AnimatedContent 的短距离淡入使用 CSS 关键帧实现。无需新增运行时依赖。上游版权与使用条件见[随 Web 分发的许可文件](public/licenses/react-bits.md)。

## 个人主页与星标仓库

个人主页按固定顺序排列。视口宽度达到 960px 时，山景横幅下方按 4:3 分成两列，每列按内容高度独立排列。左列依次显示待处理、近期活动、我的工作和打开的合并请求，右列显示继续工作和个人活动统计。窄屏先显示左列内容，再显示右列。个人设置中的「界面」只管理语言，选择后自动保存。

近期活动从当前账号可见的仓库中选取最新 5 条。点击活动可查看对应的工作项、提交或发布。评论显示当前内容的短摘录，评审显示结论，推送显示分支、短提交号和提交摘要。资源不可访问时仅显示仍可见的事件信息。旧版主页排序偏好不再影响页面。

点击左上角 OpenGit 标志返回个人主页。点击顶栏搜索框或按 Ctrl K / ⌘ K 展开资源列表。输入关键词后，建议按仓库、代码、Issue、合并请求和发布分组。点击代码命中可直达对应文件的行号。留空按回车或点击下拉中的「查看全部」进入仓库列表。输入关键词后按回车，按所有者、名称、语言或描述进行模糊筛选。导入已有仓库请从「新增 → 新增仓库」进入。

在仓库页点击「星标 / Star」，再打开右上角账户菜单的「星标仓库 / Stars」即可查看。再次点击仓库页的「已星标 / Starred」取消。星标页只搜索和排序本人已标星且仍可访问的仓库。

真实模式使用 `PATCH /api/repos/{owner}/{name}/preference`，只接收布尔字段 `star`，要求同源和 CSRF 校验。服务端读取本人的关注与静音设置，再将三项偏好一起写入 OpenGit。星标按账号保存，刷新或重新登录后仍然可见。原有 `PUT` 继续接受全部三项偏好。

## 仓库概览与代码浏览

个人和组织共用 `/{owner}`，仓库使用 `/{owner}/{repo}`。点击仓库标题的所有者名称进入个人资料或组织概览，点击仓库名回到仓库概览。发布详情使用可读标签，例如 `/alice/demo/releases/v1.7.2`。旧页面不提供兼容跳转。参数编码、系统路径冲突与权限规则见[Web 正式路由规范](../docs/web-routes.md)。

从 `/explore` 浏览仓库，从 `/new` 新建仓库，从 `/new/import` 导入仓库。组织目录和新建组织页面分别位于 `/organizations` 和 `/organizations/new`。

新建组织后进入概览。概览保留只读成员摘要，管理入口只有「设置」。组织详情 `?tab=settings`、通知 `?tab=notifications`、成员 `?tab=members` 和团队 `?tab=teams` 各有独立地址，共用左侧设置导航，窄屏改为顶部排列。只有通知页读取组织邮件开关。同名仓库仍能直接打开。

成员页按用户名筛选直接成员。只有组织所有者可打开添加、编辑成员和默认仓库角色弹窗。添加时输入用户名片段，从候选中点选或用方向键和回车选中，修改输入后需要重新选择。检索时可直接点击或轻触角色下拉，候选列表随之收起，未选中的用户名不会提交。移除成员需勾选确认。保存成功关闭弹窗并刷新列表，失败保留输入。团队页单独展示团队成员与继承关系。组织所有者可以维护成员、设置团队继承关系和默认仓库角色。

`GET /api/orgs/{org}/members/candidates?q=片段` 仅接受真实会话，逐次检查组织所有权。按用户名每页检索 200 个匹配账号，排除停用账号和已加入成员，直至找到 20 个候选或读完所有匹配账号。完整用户名匹配置顶，最多返回 20 个登录名。普通成员收到 403，组织外账号收到 404。

组织使用像素建筑图标，个人和成员使用像素人像。组织所有者可以在「组织设置」中随机生成并保存新图标。首页、组织目录、概览、成员页、设置和新建仓库的所有者下拉框使用同一个组织图标。已有组织沿用原图标种子，缺少种子时按组织名称生成。只编辑简介时，Web 把 `avatarSeed` 设为空字符串，核心保留原图标。

仓库列表由 OpenGit 的 `Repository` 摘要字段提供源码类型、星标总数和最近更新时间。源码类型按默认分支文件扩展名推断，列表排序使用服务端返回的真实值。

仓库导航依次为概览、代码、议题、合并请求、讨论区、Wiki、发布、标签、代码统计和仓库设置。窄屏下前两行各有四项，最后一行显示代码统计和仓库设置。

「概览 / Overview」显示默认分支根目录的 `README.md`，优先选择这个拼写，也识别 `readme.md` 等大小写变体。进入「代码 / Code」可查看 Markdown 源码。目录页按文件或文件夹名称、最近一次提交和修改时间三列展示，提交摘要与短 SHA 可直达提交详情。桌面端使用相对时间，秒、分钟、小时、天和周均有本地化文案，较早记录显示 UTC 完整时间；窄屏按三列顺序堆叠。

打开「代码统计 / Code statistics」页（`/{owner}/{repo}/stats`）可查看默认分支的文件数、代码行数、源码大小、语言分布与提交变更。概览不加载统计数据。仓库启用路径读取限制时，统计页会提示无法查看全仓统计。

宽屏上 README 与仓库导航左侧对齐，右侧显示仓库介绍、可见性、默认分支和最近三个已发布版本。窄屏上这些信息移到正文下方。空仓库也保留介绍。许可证链接打开默认分支根目录的原文件，支持 LICENSE、LICENCE、COPYING、UNLICENSE 及常见后缀。未找到文件时不推断授权方式。点击版本标题进入详情，维护者可在「发布」页管理草稿。

概览用 react-markdown 和 remark-gfm 渲染标题、表格、任务列表和代码块。内嵌 HTML 经过 rehype-sanitize 清洗，标题链接可在正文内跳转，相对文件链接保留分支和 `#L行号`。仓内图片通过 `GET /api/repos/{owner}/{name}/image?revision=...&path=...` 使用当前会话读取，支持未截断的 PNG、JPEG、GIF 和 WebP，沿用 ReadCode 的 2 MiB 上限。外部 HTTPS 图片由浏览器直接加载，不发送来源页地址。

代码页按文件名和后缀识别语言，README 代码块使用围栏声明的语言。两者都在服务端用 Shiki 着色，保留缩进和跨行语法。未知语言或分词失败时显示原文。单文件或代码块超过 5,000 行、131,072 个 UTF-16 代码单元或 30,000 个词元时不着色，单行分词上限为 4,096 个代码单元。README 超过 262,144 个代码单元或解析失败时以纯文本显示。

在代码目录或文件页打开「克隆 / Clone」，可以分别复制 HTTP(S) 和 SSH 地址。复制的是整个仓库的 URL，不含令牌、分支或文件路径。浏览器未提供剪贴板接口或拒绝写入时，页面会选中完整地址，提示手动复制。「下载归档 / Download archive」下载当前分支的 tar 文件，演示模式禁用下载。

默认使用 `WEB_ORIGIN` 的主机名和 Git 端口 `OPENGIT_HTTPS_PORT`（默认 8443）、`OPENGIT_SSH_PORT`（默认 2222）。演示环境未设置 `WEB_ORIGIN` 时使用 localhost。若 Git 通过独立域名或端口提供服务，请将以下配置设为 Git 客户端可访问的入口。不要包含用户名、凭据、路径或查询参数。格式错误时，页面只停用相应协议的复制按钮。

| Web 环境变量 | Helm 配置 | 示例 |
| --- | --- | --- |
| `OPENGIT_GIT_HTTP_ORIGIN` | `web.gitHttpOrigin` | `https://git.example.org:30443`，也可显式配置 `http://` 入口 |
| `OPENGIT_GIT_SSH_ORIGIN` | `web.gitSshOrigin` | `ssh://git.example.org:30222`，页面自动添加 `git@` |

## 提交历史与差异

最近提交、历史列表和详情使用服务端按 Git 作者邮箱匹配的账号。匹配后显示头像和可点击的个人资料链接，同时保留原始署名。主页贡献统计沿用相同规则。

从仓库概览或「代码」页打开「提交历史」。在目录或文件页，最近提交和历史列表会自动限定到当前路径。切换分支会保留路径并回到第一页。也可以输入仓库根目录下的相对路径，查看已删除文件的历史。列表每页显示 30 条，按 UTC 日期分组。改名后，旧路径的历史需用旧名称查询。

点击提交标题或短 SHA 打开详情。复制按钮复制完整 SHA，父提交链接可继续向前查看。详情默认展示整个提交，返回历史时保留原分支和路径。首次提交与空树比较，合并提交默认与第一个父提交比较，点击「对比基准」中的其他父提交可切换。

服务端用 libgit2 生成补丁，前端用 [react-diff-view](https://github.com/otakustay/react-diff-view) 展示统一或并排视图。输入部分路径可筛选变更文件，点击文件头可折叠。桌面端可从左侧文件列表跳转，窄屏下并排视图可在代码区内横向滚动。小型文本变更支持行内高亮，二进制文件和超过 2 MiB 的文件仅标记变更。大补丁默认折叠，单个文件的补丁超过 3,000 行或 262,144 个 UTF-16 代码单元时，展开后显示原始补丁。整次补丁超过 2 MiB 时显示截断提示，并省略不完整的汇总数字。

真实模式通过本人会话调用 [ReadCode](../docs/compatibility.md#提交历史与差异)。需要支持 `commit` 和 `commit-diff` 的服务端。账号受到路径级读取限制时无法查看提交历史和详情。演示模式的样本与真实数据隔离。

## 顶部即时通知

[NotifyHost](components/ui/notify.tsx) 在根布局挂载一次。客户端在操作完成后调用 `notify.success(t("saved"))`，也可用 `notify.info`、`notify.warning` 和 `notify.error` 显示相应类型的本地化短消息。通知显示在顶部中央，3 秒后自动关闭，也可用关闭按钮提前收起。连续操作会更新同一条通知并重新计时。打开原生模态框时，通知随弹窗展示。

个人、组织、仓库和系统邮箱设置共用此组件。界面语言在刷新后按新语言提示一次。需用户处理的校验错误、重试和验证步骤保留在表单内。即时提示不写入收件箱，不包含令牌等敏感信息。

## 个人设置与账号密码

远端模式的 `/login` 支持用户名或邮箱配合密码登录，也支持个人 Token。`/register` 要求提供唯一账号邮箱。已有账号的随机占位邮箱可以在个人资料中换成自己的 Git 作者邮箱。账号邮箱和通知邮箱独立。首次启动新增 `opengit/opengit` 初始管理员，已有同名身份保持原权限与凭据。默认密码公开，首次使用后应立即更换，当前不强制首次修改。接口、安全边界和旧 Token 账号限制见[登录与注册](../docs/auth.md)。

从账户菜单选择“个人设置 / Personal settings”进入 `/account/preferences`。桌面端左侧显示账号和分区导航，手机端导航位于内容上方。设置页使用全站顶栏。「个人资料」展示用户名、显示名称、角色、通知邮箱和公开资料编辑区，头像只可随机生成。公开资料页位于 `/{login}`，展示当前会话可见的简介、状态、网站和组织。页面按更新时间从新到旧列出该用户名下的公开仓库，与置顶或星标偏好无关。本人和协作者看到的列表也排除私有仓库。在「界面偏好」`/account/interface` 中使用站内下拉菜单选择语言，选择后立即保存并刷新，保留查询参数和锚点。密码和个人令牌登录默认勾选「保持登录 30 天」，取消后使用浏览器会话 Cookie。连续 7 天未续期会提前退出，正常访问自动续期，最晚到期时间不变。Web 改密后所有设备须重新登录。部署保留会话的条件见[认证指南](../docs/auth.md#保持登录与撤销)。

界面偏好、通知设置、访问令牌或 SSH 密钥读取失败时，点击「重试」会重新加载当前设置页。管理员在健康页点击「刷新」可重新采集指标。系统邮箱和审计日志入口在点击时加载，服务端会重新核验管理员权限。

实例管理员从 **Admin → 系统配置**（`/admin/settings`）调整传输并发与等待时间、实时订阅、浏览器连接、重试间隔、普通请求限频、自动巡检与回收周期、引用保留天数和磁盘预留。接口 `GET/PATCH /api/admin/settings` 使用当前管理员身份，提交完整设置和十进制字符串 `revision`。保存后自动回读，版本冲突时请重新加载。「恢复默认值」修改草稿，需点击「保存更改」才生效。注册策略分区通过 `GET/PATCH /api/admin/settings/registration` 单独保存注册方式和邮箱验证开关。注册方式与 SMTP 连接安全使用相同的下拉菜单，支持方向键浏览、回车选择和 Esc 取消。环境初值、持久化优先级与调低上限的行为见[系统配置与限流](../docs/upkeep.md#系统配置与限流)。

在「系统配置 → [部署配置](../docs/upkeep.md#部署配置)」中，Webhook 额外目标和 Web 导入来源在保存后生效。监听端口与受管证书组在 Core 重启后生效，浏览器写入的同源地址与 Git 克隆地址在 Web 重启后生效。状态区只展示配置情况。演示模式使用只读样例。

`GET /api/admin/settings/deployment` 返回 `core` 和 `web` 的设置、版本及生效快照。`PATCH` 每次只接收一个 `section`、对应服务的十进制字符串 `revision` 和该组字段。Core 的 `webhooks`、`network` 共用一个版本，Web 的 `imports`、`origins` 共用另一个版本。版本冲突返回 409，重新加载该组前会保留草稿。Web 配置随 `WEB_SESSION_DB` 持久化。启动时会话卷暂不可用会阻止写入，就绪检查重试读取，已加载的外部地址只在下次重启时变更。

管理员在「系统配置 → 系统邮箱」（`/admin/settings?section=mail`）启用并保存发信配置后，可输入一个收件地址并点击「发送测试邮件」。测试仅提交收件地址，调用 `SendTestEmail`，需要同步更新 Core 和 Web 的协议文件。SMTP 接受后提示查收。

用户在 `/account/notifications` 验证收件邮箱并启用通知，组织所有者在 `/{org}?tab=notifications` 调整组织活动邮件通知。Rust 核心通过 lettre 投递，不向客户端返回 SMTP 密码。头像和个人邮件功能需要数据库格式 21，组织通知需要格式 22，个人主页资料需要格式 23，详见[邮件通知](../docs/auth.md#邮件通知)。

登录后，在「账户安全」`/account/security` 修改密码、查看当前会话的最晚到期时间或退出登录。进入 `/account/credentials` 管理 GitHub.com、GitLab.com、自建 GitLab 和 GitHub Enterprise Server（GHES）导入用的个人 Token。演示模式在浏览器本地保留语言和头像，系统邮件设置仅供预览。

在「个人设置 → 访问令牌」`/account/tokens` 点击「创建令牌」，在弹窗中填写名称、选择有效期（默认 30 天）并提交。创建成功后请立即复制令牌，关闭弹窗后仅保留摘要。撤销前可核对名称和 ID。页面、弹窗和错误提示支持中英文，演示模式只供预览。权限与期限见[个人访问令牌](../docs/auth.md#个人访问令牌)。

远端模式的「个人设置 → SSH 密钥」位于 `/account/ssh-keys`，可登记本人的 Ed25519 公钥、核对 SHA256 指纹与最近使用时间、修改 UTC 到期时间或确认删除。使用方法见[个人 SSH 密钥](../docs/auth.md#个人-ssh-密钥)。页面读取失败可重试，不会显示样例密钥。

[`/api/account/ssh-keys` 接口](../docs/auth.md#web-bff-接口)从当前会话获取身份，写入要求同源及 CSRF 校验。密钥摘要仅含 ID、名称、指纹和时间字段。Web 可编辑的到期时间精确到秒，最晚为 9999 年末。若 CLI 设置了更晚的日期，读取时以 `expires: null` 表示超出显示范围，页面仍可修改期限或删除密钥。

## 语言与字体

真实账号可保存 `auto`、`zh-CN` 或 `en`，选择写入 OpenGit 本人偏好并跨会话保存。`auto` 在每次请求跟随浏览器，显式语言在不同设备登录时保持。其他标签页或设备在下一次导航或刷新时生效。演示模式使用明确标识的浏览器 Cookie，不代表真实账号保存。

首屏语言由服务端决定，HTML、metadata 和客户端共享同一词典与 UTC 时间设置。用户正文、代码、名称、标签和 API/SSE 机器字段保持原文。偏好读取失败时普通页面按浏览器降级，个人设置页显示重试且不覆盖已存值。

`npm run check:i18n` 在本地和 CI 中核对两套词典的文件、键和 ICU 参数。它还通过 TypeScript 语法树检查 `app/`、`components/`、`lib/` 和 `i18n/` 中对 `useTranslations` 和 `getTranslations` 的静态键引用。即使两套词典同时漏掉一个键，也会报告文件和行号。JSX 正文、标题、占位符、无障碍名称、确认框和操作反馈中的直接文案也会报错。品牌、协议字面值和输入示例有明确豁免。中文词典统一使用「议题」，检查时跳过 ICU 参数名。根布局无法加载时，错误页使用随应用打包的通用文案，按浏览器语言显示，无法判断时回退到英语。

拼接生成的键、用户输入和接口返回值需要单独验证。新增事件、状态或权限来源时，同步更新中英文词典和 `tests/i18n-*.spec.ts` 中的渲染用例。构建后运行 `npm run test -- tests/i18n`，验证两种语言的页面标题、表单失败提示与三种视口。运行 `npm run test:integration:local -- --i18n-only`，在临时 TLS 实例验证议题回复和依赖选项、窄屏键盘操作、团队与安全表单、讨论区、Wiki 和 README 脚注的双向链接。加上 `--postgres` 可改用 PostgreSQL。已有 Web 生产构建和服务端程序时可追加 `--skip-build`。

字体为固定 Fusion Pixel `2026.11.10` 的简体比例版与等宽版，OFL、来源和 SHA-256 见 `public/fonts/fusion-pixel/manifest.json`。所有受支持 Unicode 码点按不重叠范围分片，浏览器按内容请求，不预加载字体。字体失败时继续使用系统回退，缺字与 emoji 允许系统回退，任意 emoji 不保证固定字格。代码使用原生 12px，保留制表符、原文复制和区域横向滚动。

[Web 配置](next.config.ts) 仅对文件名带 12 位内容摘要的 Fusion Pixel `.woff2` 分片设置 `Cache-Control: public, max-age=31536000, immutable`。浏览器在一年内可直接复用已缓存的分片，普通刷新无需向服务器重新确认。字体内容更新时，生成器会改变文件名。首次访问、缓存被清除或页面用到新字符分片时仍需下载。

```sh
npm run check:i18n
npx playwright install chromium firefox webkit
npm run test:fonts
```

多引擎字体专项使用独立配置，覆盖分片缓存头、普通刷新复用、延迟、失败、真实选字、等宽测量、复制、DPR 2、布局缩放与 Chromium 原生页面缩放。Firefox/WebKit 原生 zoom 和系统剪贴板写入未验。字体生成仅在维护资产时运行 `python3 scripts/build-fonts.py`，先安装 `scripts/build-fonts-requirements.txt` 中固定工具。普通构建使用已提交资产，不下载上游字体。

## 管理员健康与审计

remote 模式下仅实例管理员可见账户菜单中的 Admin 入口。在 Admin 查看健康状态、执行运维操作、管理系统配置、组织、项目和用户。审计日志位于「个人设置」。页面与 BFF 每次通过当前用户令牌重新核验管理员权限，读取真实 Stats、GetMonitoring 和 Audit，普通用户直接访问页面返回 404，管理接口返回 403。真实页面无角色演示开关，审计原始详情不返回浏览器。授权、分页和统计口径见[管理员访问](../docs/auth.md#web-管理员访问)。

「运维 / Operations」位于 `/admin/operations`。页面显示前 100 个仓库的索引就绪情况、最近巡检和回收结果，以及本人最多 50 条平台任务。重建索引、创建在线备份、运行维护、轮换服务令牌和取消或重试任务均在弹窗内确认。切换语言时，任务状态、校验提示和操作结果随界面语言显示。演示模式只供预览。操作范围和确认步骤见 [Web 运维](../docs/upkeep.md#web-运维)。

「组织管理」「项目管理」「用户管理」使用紧凑列表，每页默认 20 条。翻页保留搜索和筛选，重新搜索回到首页。前两者使用上游游标，链接保留最近 32 个回退游标，可随时回首页。用户管理按用户名排序，通过偏移分页。

在 `/admin/organizations` 可新增组织，当前管理员成为所有者。可在列表或详情中编辑名称和简介，也可从详情页进入该组织的项目列表。删除需输入组织名，组织名下还有仓库（含回收站）、项目（含已关闭）或待接收的仓库转移时无法删除。

在 `/admin/projects` 可为已启用的用户或组织新增项目、编辑名称和简介、关闭项目。勾选「包含已关闭」再搜索可重新打开项目。删除时需输入完整的 `所有者/项目名`。删除项目会清除看板和卡片，关联的议题和合并请求仍保留。

所有操作均需二次确认。服务端写入前核对组织原始资料或项目版本，若发生冲突，请刷新后再操作。管理权限不额外授予仓库或看板的访问权。需要同时更新 Core 与 Web 协议文件。

在 `/admin/users` 新增用户、分配普通用户或实例管理员角色、禁用、启用和删除都需二次确认。删除还需输入用户名。操作完成后重新读取目录，演示模式只读。账号删除后原用户名不可复用。权限、凭据撤销与资源交接条件见[用户管理](../docs/auth.md#组织管理项目管理与用户管理)。

集群发布后可用 `node scripts/test-admin-cluster.mjs` 验证现有 HTTPS 入口，需显式设置 `OPENGIT_TEST_URL`、0600 的 `OPENGIT_TEST_TOKEN_FILE` 和私有集群 CLI。可设置 `OPENGIT_ADMIN_STORAGE_STATE` 回读部署前会话，`OPENGIT_ADMIN_REPORT_DIR` 指定脱敏报告目录。该入口会创建并最终禁用一个临时普通账号，原账号不变，调用者负责撤销自己的临时管理员令牌。

## 讨论区与 Wiki

`/{owner}/{repo}/forum` 支持按分类、状态和关键词筛选讨论，搜索范围包括回复。发帖后进入主题详情，可引用、就地编辑或确认删除回复。关闭后需重新打开才能继续回复。详见[讨论区](../docs/forum.md)。

`/{owner}/{repo}/wiki` 支持检索标题、路径和正文，目录按快照续页。编辑器保留 Markdown 原文，预览与详情共用清洗后的渲染。选择历史版本可预览并确认恢复。已删除的页面可通过目录中的「包含已删除的页面」找回。详见[Wiki](../docs/wiki.md)。

这两组页面和仓库导航遵循账号或浏览器的语言偏好。自定义分类、标题、路径和正文按原文显示。演示模式与归档仓库只读，真实写入通过带 CSRF 的同源接口提交。[知识协作验收](tests/knowledge-live.spec.ts)使用临时服务和两种身份验证读写边界。

## Git 标签

在仓库导航中点击「发布」旁的「标签」，或直接打开 `/{owner}/{repo}/tags`。有仓库读取权限的用户可查看 Git 标签名称与目标对象 ID。演示模式仅供查看。

在 remote 模式下，未归档仓库的维护者和仓库管理员可创建标签、修改标签指向或确认删除。接口沿用 `/api/repos/{owner}/{repo}/tags`，写入时由服务端校验权限和引用保护规则。旧地址 `/{owner}/{repo}/settings?tab=tags` 返回 404。议题标签仍通过议题页的「标签管理」弹窗维护。

## 仓库设置

从仓库详情打开「仓库设置 → 访问权限」，或直接访问 `/{owner}/{repo}/settings?tab=access`。顶栏搜索的权限结果也会打开这个标签。桌面端标签位于左侧，窄屏位于表单上方。切换标签、前进和后退时保留未保存的输入，刷新会重新读取已保存的内容并恢复所选标签。

在 remote 模式，read、triage、write 角色点击「仓库设置」会直接进入只读的「访问权限」，可查看有效角色、授权来源、协作者和保护规则。维护者和仓库管理员默认打开「常规」。只有未归档仓库的管理员可在「访问权限」中修改协作者、默认保护策略、引用规则和路径规则。受限令牌仍须满足服务端授权范围。演示模式仅提供只读的「访问权限」。权限接口继续使用 `/api/repos/{owner}/{repo}/access` 及其子路径，旧的独立权限页面返回 404。

维护者和仓库管理员可以打开「安全」标签（`?tab=security`）管理部署密钥和验证提交签名。签名者、指纹和提交标识保留原文。

「常规」可修改仓库描述，并在有权限时显示 Git LFS 对象数量、已用容量和仓库配额。用量只对仓库维护者和实例管理员公开。仓库管理员还可以更改默认分支和可见性，并通过「Webhooks」标签管理订阅。可用 `/{owner}/{name}/settings?tab=webhooks` 直接打开该标签。

代码页打开 Git LFS pointer 时，会显示指针内容和「下载原文件」操作。下载按当前提交中的实际路径执行读取权限检查，流式传输期间也会再次复核。非 LFS 文件、损坏对象、登记长度不匹配或路径规则拒绝时，Web 返回错误，不会回退为对象 ID 下载。详细的客户端、存储和维护约束见 [Git LFS 大文件](../docs/lfs.md)。

新增 Webhook 默认选择 `push`。可编辑事件和地址、轮换密钥、启停、确认删除及刷新投递结果。页面通过同源 `/api/repos/{owner}/{name}/webhooks` 调用四个固定 RPC。写操作要求 CSRF，编辑和删除还需当前版本。服务端负责签名与发送，网络配置和验签见 [Webhook 指南](../docs/webhooks.md)。

## 真实协作工作流

remote 模式已接入个人或有权限组织建仓、基础设置、Issue 全流程、MR/Review、组织成员及仓库访问策略，以及 Release 列表、详情和附件下载。仓库和 Issue 列表持续追页，未知星标和评论数量显示“—”。个人主页跨仓请求限制并发，贡献趋势和语言分布通过服务端 `GetHomeStats` 聚合。近期活动使用 [`ListEvents` 的最新页查询](../docs/compatibility.md)，升级时先更新核心，再更新 Web。真实统计的集群性能和跨账号回归仍需按计划单独验收。

### 富文本与议题

议题描述、合并请求描述和发布说明共用富文本编辑器。可用工具栏编排标题、粗斜体、删除线、引用、行内代码、代码块、列表、任务清单、分隔线、链接、HTTPS 图片和表格。点击「Markdown」可直接编辑源码。正文保存为 Markdown，详情页按 GFM 渲染并过滤原始 HTML 和危险链接。切换模式或单独修改标题会保留原始正文。三种正文的上限均为 65,536 个 UTF-8 字节。

在「议题 → 新建议题」和详情页的「编辑 Issue」中，具有分流或更高权限的用户可搜索并多选标签和指派人。里程碑为选填单选项，选择「无里程碑」可清除。议题列表和标签选择框旁的「标签管理」打开同一弹窗，可创建标签、修改颜色和描述、确认删除未使用标签。表单内管理标签会保留议题草稿。指派人下拉框打开后按登录名分页查询，每次最多 30 人。部署时先升级支持 `ListIssueAssignees` 和 `Label.expected_exists` 的核心，再更新 Web 与协议文件。详见[议题操作与权限](../docs/relations.md)。

### 合并请求

在目标仓库打开「合并请求」，用「筛选合并请求」下拉框查看全部、开放、已合并或已关闭的请求。点击「新建合并请求」进入 `/{owner}/{repo}/pulls/new`。筛选框和表单下拉框均使用站内主题，支持键盘操作。

先选择源仓库，再选择源分支和目标分支。可选来源为当前账号有写入权限的本仓库或未归档的直接 Fork。切换源仓库后，需从更新后的列表中重新选择源分支。目标分支始终来自目标仓库，优先选中默认分支。同仓合并时，源分支和目标分支必须不同。填写标题和描述后，可勾选「草稿」再提交。跨仓来源依赖 [`Repository.upstream_id`](../docs/compatibility.md)，升级时先更新核心，再更新 Web 及其协议文件。

合并请求支持快照差异、版本历史、精确提交评审、行内回复与解决、可信检查和合并预览。已撤回的批准在评审历史中保留并标记为已撤回。撤回不会恢复同一评审者更早的决定。合并需确认当前源与目标提交，保护规则由后端复核。

### 发布

未归档仓库的维护者和仓库管理员可在「发布」列表点击「创建发布」，进入 `/{owner}/{repo}/releases/new`。「目标」下拉框优先选中仓库的默认分支，可切换到其他分支或尚未关联发布的 Git 标签。创建页无需另填标签。

- 选择分支时，系统根据标题生成标签名。例如标题 `Release 1.2` 对应 `Release-1.2`。保存草稿时确定名称，正式发布时才创建 Git 标签。
- 选择已有标签时，发布沿用该标签。要指定与标题无关的版本号，可先在[标签页](#git-标签)创建 Git 标签，再选它作为目标。

填写标题和发布说明后，可添加附件、标为预览版、保存草稿或直接发布。创建成功后进入详情页，可继续编辑说明、给草稿上传附件或发布草稿。服务端校验权限、附件大小、文件名、长度和 SHA-256 摘要。如果上传响应丢失，页面会读取草稿附件清单。对同名且等长的附件，浏览器从已校验 SHA-256 的下载流逐块比对本地文件。内容一致时可以确认已有附件，无需再次上传。内容不同时，保留草稿会清空文件选择并保持草稿状态，可更名后重选。删除响应丢失时，先重读附件清单或返回发布列表核对。标签名恰为 `new` 的发布详情使用 `/{owner}/{repo}/releases/~new`。

### 协作接口与集群验收

新增兼容 `ListCommentPage`，默认 50、最多 200 条，并将 protobuf 响应限制在 3 MiB。首屏读取最早与最新的有界页面，中间缺口显示“加载更多”，SSE 刷新保留草稿与已加载评论。Issue 时间线达到 200 条时明确提示可能不完整。附件下载上限为 1 GiB，传输检查长度与 SHA-256，校验完成后才交付末块。

部署后可运行 `scripts/test-workflows-cluster.mjs`。需要显式 HTTPS `OPENGIT_TEST_URL`、0600 临时管理员 `OPENGIT_TEST_TOKEN_FILE`、受信 `OPENGIT_GRPC_TARGET`、`OPENGIT_GRPC_CA_FILE`，以及按需配置 `OPENGIT_GRPC_SERVER_NAME`、`OPENGIT_PROTO_FILE`、`OPENGIT_ADMIN_CLI`。可传 `OPENGIT_ADMIN_STORAGE_STATE` 检查升级前会话，`OPENGIT_WORKFLOWS_REPORT_DIR` 指定报告。只操作自建临时普通账号、组织和仓库，结束后撤销令牌、禁用账号、删除组织并软删除仓库。软删数据遵循产品保留期，调用者负责撤销临时管理员令牌。

## 本地启动

已使用 Node.js 22 和 npm 10 验证。在仓库根目录运行以下命令。

```sh
cd web
npm ci
npm run dev -- --hostname 127.0.0.1 --port 3010
```

打开 [个人主页](http://127.0.0.1:3010/) 即可操作。页面从本地样例读取数据，不需要 OpenGit 服务、数据库或个人令牌。

## 体验路径

| 页面 | 可以验证的操作 |
| --- | --- |
| [登录](http://127.0.0.1:3010/login) 和 [首次接入](http://127.0.0.1:3010/activate) | 显隐只读示例值，查看本机 og 操作说明，进入演示个人主页 |
| [个人主页](http://127.0.0.1:3010/) | 用 Ctrl K 或 ⌘ K 聚焦搜索，输入 `#42` 并选择对应议题，或输入 `terminal` 后回车筛选仓库，Esc 清空搜索 |
| [代码搜索](http://127.0.0.1:3010/search?q=stream) | 搜索可见仓库源码，按仓库、分支或路径筛选，查看高亮片段并打开对应源码行 |
| [符号搜索](http://127.0.0.1:3010/search?kind=symbol&q=stream) | 在「筛选条件」中勾选「符号」，按名称子串或精确符号名搜索，可同时指定仓库、引用、路径、语言和声明类型。样例可输入 `open_repo_stream`、`rust` 和 `function`。点击结果跳到声明行 |
| [仓库列表](http://127.0.0.1:3010/explore) | 按所有者、名称、语言或描述过滤，用键盘或触屏切换排序 |
| [星标仓库](http://127.0.0.1:3010/stars) | 在账户菜单打开本人已标星的仓库，清空筛选仍保留星标范围 |
| [仓库总览](http://127.0.0.1:3010/alice/demo) | 在 README 点击 Rust event stream 跳转至源码第 2 行。使用星标和关注，查看仓库介绍、许可文件和最近发布，点击版本标题进入详情 |
| [代码树](http://127.0.0.1:3010/alice/demo/tree) | 逐级进入 `crates/core/src/activity.rs`，打开分支下拉并切换到 `fix/stream-retry`，对照文件内容和 OID，打开「克隆」复制两种地址，使用路径导航返回 |
| [Issue 列表](http://127.0.0.1:3010/alice/demo/issues) 和 [详情](http://127.0.0.1:3010/alice/demo/issues/42) | 筛选打开和关闭状态，查看说明与对应时间线。MR #43 不出现在 Issue 中 |
| [通知](http://127.0.0.1:3010/notifications) | 筛选未读，单条标记或跳到来源，核对个人主页与顶栏计数 |

搜索页会把关键词和筛选条件写入地址栏。多次传入 `repo` 可同时指定多个仓库，例如[同时搜索两个仓库](http://127.0.0.1:3010/search?q=alice&kind=repository&repo=alice%2Fdemo&repo=alice%2Fterminal-ui)。保存查询保留全部仓库和筛选条件。再次点击保存的名称时，Web 通过 `POST /api/search/saved/{name}/run` 运行当前账号的定义，服务端重新检查权限。修改筛选条件会退出保存查询模式。

点击「加载更多」会追加结果，同时记录刚加载一页的起始游标。刷新后直接从该页开始显示，可点击「返回第一页」从头浏览。真实游标会过期，服务重启或检索范围变化后也可能失效，重新搜索即可获取新结果。地址栏只保存条件和位置，不保存命中内容。

符号模式与其他资源类型互斥，暂不写入保存查询。页面参数 `q` 对应同源 `GET /api/search` 的 `query`，按符号名称子串匹配。`name` 按全名匹配，两者至少提供一项。`language` 和 `symbolKind` 按语言和声明类型精确匹配，所有条件取交集，匹配时忽略英文字母大小写。使用返回的 `cursor` 继续翻页。直接检索 Git 和提取不完整分别显示提示。真实结果链接固定到搜索时的可达提交及声明行，打开时服务端再次检查权限。

fixture 模式下星标、关注和已读状态仅在站内切换页面时保留，刷新后重置。未知仓库、分支、路径和 Issue 返回 404。fixture 模式不接收真实凭据，Issue 写操作与归档下载保持演示边界。remote 模式会通过 BFF 使用真实会话、仓库数据、Issue 评论和归档下载。

页面默认继续使用本地样例，方便视觉回归。设置 `OPENGIT_WEB_DATA_SOURCE=remote` 后，Node Route Handler 会提供真实 P0 BFF、会话存储、动态 gRPC 客户端和仓库 SSE。配置 `OPENGIT_GRPC_TARGET`、TLS/CA、`WEB_SESSION_KEY`、`WEB_SESSION_DB`、`WEB_ORIGIN` 和服务端可访问的 `OPENGIT_WEB_API_ORIGIN` 后，使用下文真实集成套件验证上游。生产镜像和 Helm 发布入口见 [`../deploy/helm/opengit-web`](../deploy/helm/opengit-web)。

## 验证

在 `web/` 下运行。首次使用 Playwright 时需安装 Chromium 和 WebKit。

```sh
npx playwright install chromium webkit
npm run typecheck
npm run lint
npm run build
npm run test:probes
npm test -- --workers=2
```

默认测试会使用生产构建，在 `127.0.0.1:3110` 临时启动并关闭服务。测试覆盖 1440 × 900 桌面视口以及 390 × 844、320 × 640 两种触控视口，包含跨仓资源、非法路径、重复分支参数、未读计数和减少动态效果等检查。顶栏菜单回归使用 WebKit，实际点击或轻点新增组织、新增仓库和个人设置，检查跳转和菜单边界。其余用例默认使用 Chromium。

`/api/live` 只检查 Web 进程，供 startup/liveness 使用。`/api/ready` 检查会话密钥、SQLite 完整性和可回滚写事务，再检查 OpenGit 健康及可选的 `OPENGIT_COMPATIBLE_VERSION`。故障仅返回固定脱敏 503。会话与游标 SQLite 初始化成功后才缓存连接，临时冷启动锁释放后允许下次操作重试。`test:probes` 在独立临时进程中覆盖九类负向和锁恢复场景，真实上游的就绪、版本拒绝与恢复由完整集成入口检查，协议回归另验证游标冷启动锁恢复。

开发服务使用 `.next-dev/`，生产构建使用 `.next/`。已有本地开发服务时，可直接复跑相同用例。

```sh
OPENGIT_TEST_URL=http://127.0.0.1:3010 npm test -- --workers=2
```

## 真实 OpenGit BFF 集成验收

在远端模式下，先到 `/account/credentials` 添加凭证。依次填写凭证名称、托管平台、自建实例地址和访问令牌。公有平台无需填写实例。进入 `/new/import`，选择凭证和来源仓库，核对目标所有者、仓库名及来源默认分支，再启动预检。在「近期导入任务」核对快照，30 分钟内点击「确认导入」。刷新后可查看本人最近更新的 50 项任务，取消未完成任务、重试失败步骤，或在建仓结果不明时选择「核验并继续」。Git 核验成功后可打开仓库。

GitLab 列表按凭证保存的根地址拼接项目路径，避免反向代理返回的克隆地址改变协议、端口或前缀。

自建 GitLab 可直接填写 HTTP 或 HTTPS 根地址，例如 `http://gitlab.example.org:8080/gitlab`，无需管理员登记。HTTP 会明文传输令牌和仓库数据，请仅在可信网络中使用。GitHub.com、GitLab.com 和 GHES 仍要求 HTTPS。详见[仓库导入](../docs/imports.md)。

运行 `npm run build` 后，`node scripts/test-integration.mjs --skip-build --imports-only` 可单独验证隔离的 HTTPS 和 HTTP 来源、浏览器确认与重试、执行中取消、过期快照回收、平台重试耗尽、LFS、协作历史续传和重启后选仓，需先在根目录构建 release 的所有二进制，并提供 Git 与 OpenSSL。

### 失败提示和结果核对

页面只展示本地化错误和有效的请求 ID。排查时可复制 ID，并与响应头 `x-request-id` 和错误体 `error.requestId` 核对。未收到响应时可能没有 ID。读取失败可按提示重读，收到 `Retry-After` 后请等倒计时结束。通知续页失败保留已读页，重试沿用原游标。

修改遇到版本冲突时，先读取当前内容，与本页草稿对照再提交。离开页面会丢失未保存的草稿。创建 Issue、评论和 Release 时若响应丢失，页面可按原幂等键查回执。其他操作请核对当前邮箱、仓库、分支、成员、评审或任务状态。结果未确认前请勿重复提交。上传完成和绑定完成是两步，补传前先核对已上传项。无权或会话过期时请重新授权并读取最新状态。

### 本地双库验收

在 `web/` 运行 `npm run test:integration:p05` 可使用临时 SQLite 并加入慢读测试。PostgreSQL 需要在 PATH 中提供同版本的 `initdb`、`pg_ctl` 和 `psql`，以普通用户运行 `npm run test:integration:local -- --postgres`。后者在私有临时目录创建只监听 Unix 套接字的 Core 数据库，Web 会话仍使用独立 SQLite。两个入口分别复制生产包，注入停服与重启仅作用于本轮临时进程。

默认 Playwright 用例验证 fixture 原型和未配置 upstream 时的安全边界。使用 `npm run test:integration:local -- --skip-build --security-only` 可单独验证临时 SMTP、邮箱验证、密码找回、TOTP、恢复码和匿名 Git。使用 `npm run test:integration:local -- --skip-build --deployment-only` 可单独验证部署配置的授权、冲突、保存、TLS 重启和恢复默认值。追加 `--postgres` 可复用同一生产构建切换数据库。当前真实验收入口先执行隔离导入验证，再运行十七套，各套最低项数见[验收脚本](scripts/test-integration.mjs)，覆盖多仓保存与符号检索、账号、个人 SSH 密钥、提交历史与差异、仓库 Webhook、个人语言偏好、真实协作工作流、权限与 SSE 故障。这是当前验收要求，通过结果以[验收记录](../docs/validation.md)中的对应版本为准。此前账号密码 43 项和四套 38 项记录作为历史证据保留。生产验收仍有后文列明的缺口。

| 套件 | 项数 | 验收范围 |
| --- | --- | --- |
| `tests/auth-live.spec.ts` | 7 | 个人令牌弹窗创建、登录与撤销、初始管理员、占位邮箱、320 像素注册与邮箱登录、本人邮箱更换、响应丢失后核对与隐私、重复及权限注入拒绝、跨会话改密撤权、CSRF |
| `tests/admin-live.spec.ts` | 16 | 部署设置、重启与恢复、运维弹窗、管理列表翻页、组织和项目跨所有者权限与冲突、中文窄屏组织、项目与用户操作确认、登录和角色回读、实例管理员菜单及页面、匿名与仓库管理员拒绝、真实统计监控与审计、分页脱敏、三视口、旧会话撤权及普通注册 |
| `tests/mail-live.spec.ts` | 1 | 仅回环 SMTP 接收，核验系统配置权限与脱敏、测试邮件收发与拒收、邮箱验证、新通知投递和停用 |
| `tests/integration.spec.ts` | 11 | 健康、会话、项目游标续页、建仓重放与冲突、请求 ID、仓库与事件历史、Issue、子目录、多级分支、中文路径、按分支下载归档与逐字节比较、评论与幂等、CSRF 拒绝、退出重登，以及评论 SSE 与登出终止流 |
| `tests/permissions-live.spec.ts` | 7 | 匿名拒绝、reader 浏览与协作、writer 修改他人 Issue、仓库 admin 与实例 admin 分离、outsider 隐藏资源及已有会话撤权 |
| `tests/interaction-live.spec.ts` | 14 | 邮箱冲突与 Core 停服恢复、会话过期，以及三种视口 × 中英文 × 两种动效的键盘登录、弹窗回焦、Issue 冲突、附件与通知重试 |
| `tests/notifications-live.spec.ts` | 7 | 原游标重试、超过 50 条分页、全部未读摘要追页、单条已读持久化、稳定仓库 ID 来源解析、首次刷新失败与恢复、30 秒及可见性轮询、撤权后移除与非法已读 ID 拒绝 |
| `tests/preferences-live.spec.ts` | 7 | 设置导航、随机头像、即时语言选择、小屏改密与退出、本人接口、双设备上下文持久化、账号隔离、真实表单、CSRF 与非法输入、真实读取和保存失败恢复、Web 重启 |
| `tests/ssh-keys-live.spec.ts` | 3 | 个人公钥增删、到期与恢复、用测试剪贴板捕获代码页复制的 HTTPS 和 SSH 地址并实际克隆、比较提交、最近使用、账号隔离、输入与 CSRF 校验、中英文三视口 |
| `tests/sse-recovery-live.spec.ts` | 20 | 系统配置授权与热更新、注册门禁、邮箱与部署分区、限流等待、已确认 ID 重播、Web/OpenGit 重启、实际 epoch 轮换、超过 200 条事件分页、游标绑定与失效、页面自动恢复、撤权清理、跨仓与跨会话、多标签共享、后台释放与补读、429 轮询恢复、订阅满额时下载归档、会话绝对到期和真实 int64 重播 |
| `tests/repositories-live.spec.ts` | 15 | Git 标签导航与管理、仓库设置标签切换与草稿保留、README 渲染、私有图片权限、源码行跳转与高亮、星标持久化与账号隔离、仓库排序、Webhook 管理、权限、真实推送至临时 HTTPS 验签接收端、个人建仓、版本设置、空仓、越权、中文小屏、原生 Git 推送克隆和超过 200 条的仓库及 Issue |
| `tests/knowledge-live.spec.ts` | 3 | 中文多级 Wiki 路径、Markdown 预览与删除恢复、讨论检索、回复编辑与引用、关闭重开及窄屏读者权限 |
| `tests/issues-live.spec.ts` | 14 | 中英文回复与依赖选项、回执核对、部分上传恢复与下载校验、富文本与 Markdown 回读、标签弹窗、多选下拉与里程碑选填、窄屏新建编辑、状态与受限元数据、多人指派、冲突保稿、未知结果幂等重试和 201 条讨论分页及 SSE |
| `tests/mr-live.spec.ts` | 16 | 评审、入队和合并结果核对、同仓与私有 Fork、版本 diff、撤回批准与保护、合并请求通知跳转、可信检查、讨论分页及超 4 MiB 历史、浏览器确认合并 |
| `tests/access-live.spec.ts` | 13 | 团队和安全表单双语布局、组织资料丢响应回读、成员与授权变更冲突核对、仓库设置中的访问权限、五种角色和撤权、协作者与引用规则、组织通知、候选用户名检索、成员与默认角色弹窗、团队继承接口与循环检查 |
| `tests/releases-live.spec.ts` | 6 | 创建响应丢失后的回执核对、独立发布页、分支与已有标签、富文本回读、详情地址、草稿可见性、中文小屏、同名附件内容比对及上传和删除响应丢失后的回读 |

read 角色可以创建普通 Issue、发表评论和关闭自己的 Issue，修改他人 Issue 或 labels 等受限元数据返回 403。write 可以修改他人 Issue，仍不具备实例管理员身份。测试临时授予 outsider 仓库 admin，验证其权限只影响该仓库，结束后撤销。新增矩阵覆盖 triage、maintain、组织默认角色与团队继承。Issue 提供真实新建、编辑、状态、标签、里程碑和多人指派界面。

从顶栏铃铛进入[收件箱](app/(app)/notifications/page.tsx)，通知列表单栏占满页面内容区。可切换「全部」与「未读」，悬停在勾选按钮上会显示「标为已读」。

远端模式下，收件箱每页读取 50 条，页面可见时每 30 秒刷新一次，返回页面时立即刷新。刷新失败时显示错误，只有成功获取空列表才显示「已全部处理」。个人主页和顶栏的全部未读摘要持续追页。单条已读在上游持久化，刷新页面并通过 API 回读。来源跳转先按稳定仓库 ID 解析当前可见仓库。带编号的通知按工作项类型进入议题或合并请求，来源暂时无法解析时保留未读状态。轮询按当前页起点重读并替换整页，撤权后即使没有新增事件也移除旧记录。已读接口拒绝缺失、零和畸形 ID，不能触发全部已读。

仓库 layout 共享唯一 SSE provider。断流按最后已确认 ID 自动重连，游标丢失、过期、伪造、超前或跨会话/仓库返回 409 并重新获取历史快照。签发游标上界不替代客户端确认位置。SSE 开流前以单条历史查询核对当前代次，实际 epoch 轮换后旧游标返回 409。撤权后终止流并清理旧内容，保留其他仓库和会话。切到后台后标签释放连接，恢复可见时从最后确认的位置补读。新事件会刷新 Issue 页面。

[订阅管理](lib/events/subscriptions.ts)按 Web 进程统计浏览器 SSE 连接和上游订阅，开流时通过 `GetEventStreamLimits` 读取限额，默认分别为 256 条和 64 条。账号、会话和单条订阅均无额外的连接数上限。同一会话内，仓库 ID、代次和已确认进度一致的标签共享上游。即使上游订阅名额已满，仍可在浏览器连接总数允许时加入匹配的订阅。

每个读者有独立的应用队列，最多缓存 64 条消息、256 KiB。单个标签读取缓慢或关闭时，其他标签继续接收事件。每个 Core 实例默认提供 64 个独立订阅名额和 96 个分类传输名额。建连与历史查询仍受请求限频保护，连接内的定期权限复核不消耗额外请求额度。详见[协议矩阵](../docs/protocol-matrix.md#sse-续读与恢复)。

收到明确的订阅容量信号时，可见页面切到 `POLLING`，按配置的重试间隔加上 0 至 2 秒随机延迟补读历史并重试，默认约 15 至 17 秒，容量释放后自动恢复 `LIVE`。历史可用时无需手动操作。其他 429 或连续失败仍提示重试，降级后默认每 30 秒补读。自动重连、手动重试和页面重新可见都遵守 `Retry-After`。

### 一键创建临时实例

在 `web/` 下运行。需要 Rust、Node.js、Git、OpenSSL、OpenSSH（`ssh` 和 `ssh-keygen`）、tar 与已安装的 Playwright Chromium。SSH 验收仅在回环地址上使用临时密钥。

```sh
npm run test:integration:local
```

P0.5 高风险入口在十七套验收前额外运行一次真实慢读故障。

```sh
npm run test:integration:p05
# 已有当前生产构建时
npm run test:integration:p05 -- --skip-build
```

慢读场景仅在第三个临时私有仓库运行，Node HTTP 客户端建立生产 BFF 会话后暂停 TCP 响应读取，调用真实 gRPC Comment 生成事件，保持产品 64 项/256 KiB 队列限制不变。最多生成 30000 条事件，负载阶段最长 180 秒。独立实例只在负载期间关闭请求限速，故障结束后重启恢复默认限速再跑完整十七套。此项是传输故障验收，不能用于默认限速下的性能结论。结果单独记录于 `summary.json` 的 `slowConsumer`，不计入 Playwright 项数。

入口默认先执行 `cargo build --locked --release --bins` 和 Web 生产构建，再创建独立 SQLite OpenGit、CA/证书及 `alice`、`reader`、`writer`、`outsider` 四种身份。四个个人令牌有效期均为 3600 秒。准备两个私有仓库 `alice/web-p0`、`alice/web-other`，主仓包含两个分支和 Issue #1，并预置 55 条通知。alice 是两仓 owner 和实例管理员，reader 对两仓有 read，writer 仅对主仓有 write，outsider 初始没有仓库权限。

生产 Next.js 通过仅监听回环地址的 HTTPS 反代提供入口，保留 Secure Cookie。gRPC 校验临时 CA 与 `localhost` 主机名，Chromium 仅在本次临时 Web 证书验收中允许未受系统信任的证书。独立 runner 创建随机秘密路径的回环控制服务，仅操作自有进程、临时 SQLite 和上述测试仓库，注入断流、进程重启、实际 OpenGit epoch 轮换、游标丢失/过期、未来十秒的会话绝对 deadline 与授权变化。订阅满额场景通过 64 条真实 gRPC `Subscribe` 触发，大 ID 通过停服后调整临时 SQLite 序号、重启并调用真实评论 RPC 生成。控制服务不进入 Web 产品路由，也不向已有实例开放。

已有与当前源码一致的 Rust release 和 Web 生产构建时，可以使用 `npm run test:integration:local -- --skip-build`。设置 `OPENGIT_TEST_BIN_DIR` 可指定同一候选的四个程序所在目录，必须同时加 `--skip-build`。两库复跑时比对报告的 Core SHA-256 和 Web 构建 ID。交互套件还会延迟客户端脚本，在页面接管前展开议题编辑区，再确认表单可用。无论成功还是失败，入口都会尝试撤销本次创建的测试令牌、关闭控制服务、停止自有进程并删除临时配置、凭据和数据，不读取已有 `og` 登录配置。脱敏日志、Playwright JSON 和清理状态保存到忽略提交的 `playwright-report/integration-local-<timestamp>/`，以 `summary.json` 回读十七套测试数、通过数、`skipped`/`unexpected`/`flaky` 均为零及清理结果。任一测试失败、跳过、flaky 或清理异常都会返回非零退出码，撤销或清理异常另记入 `cleanupErrors`。

`npm run test:integration` 运行全部十七套。完整入口会设置 `OPENGIT_TEST_REQUIRE_EXTENDED=1`，缺少必要身份、第二仓库、写入许可、临时密码账号许可或 runner 私有控制入口时直接失败。不要用仅运行基础用例或跳过扩展用例的结果声明完整验收。

### Web 性能基线与发布前检查

单独检查 SSE 持续运行时，在已有生产构建的 `web/` 中执行 `npm run test:performance -- --skip-build --sse-soak`，加 `--postgres` 切换到临时 PostgreSQL。该模式保留默认限频，临时令牌有效期为 9,000 秒，结束后撤销。Chromium 持续运行至少两小时，每轮在同一连接上每十秒写入并接收一次评论，共六次。关闭连接，确认上游释放，再离线写入一条，用最后收到的 ID 重连。按原游标查询历史，要求代次不变且七个 ID 与实时和重播结果逐一相等。报告的 `sseSoak` 单独记录每轮送达耗时、重播耗时、末条 ID 和累计运行时间。此模式不参与三轮性能比较。

在 `web/` 下运行 `npm run test:performance`。该命令构建 release 二进制及 Web 生产包，单独启动临时 SQLite、HTTPS 和 Chromium，复用上文的四身份双仓数据及清理流程。无需启动导入进程，也不执行完整十七套验收。已有构建可加 `-- --skip-build`。默认使用 `../target/release` 和当前 Web 工程的 `.next`。可设置 `OPENGIT_PERF_BIN_DIR` 和 `OPENGIT_PERF_WEB_DIR` 分别指定含 `opengit`、`og` 的目录和含 `.next`、`public` 的工程目录，指定后必须加 `--skip-build`。每次都将生产包复制到临时目录运行。报告保留每组逐次耗时 `performance.samplesMs`，检查器从原始样本复算分位数。

- 在同一台机器上固定构建、浏览器版本、电源模式及并发背景负载。首轮首页导航单列在 `performance.cold`，随后 20 次完整导航使用同一浏览器上下文，记录 TTFB 和首次内容绘制 FCP，同时检查可见仓库链接。FCP 可能早于交互就绪。
- 在已登录页面按固定顺序轮流请求仓库、含 55 条评论的 Issue 和事件历史。每类预热 3 次，随后各测 100 次。计时从发起 `fetch` 到完成 JSON 解析，检查仓库、首屏评论、严格递增的事件 ID 及分页游标。
- 订阅后串行写入 20 条评论，每次从发起写入计至读取对应的 SSE 帧。再做 20 次离线写入，从携带已确认 ID 和 epoch 重新开流计至收到重播。最后分别重启 Web 和 Core，记录恢复就绪及重播耗时。回读全部 42 条新增事件并确认关闭流后上游占用归零。任一失败立即中止。
- 报告位于 `playwright-report/integration-local-<timestamp>/summary.json`。`artifacts` 记录 Core 二进制的 SHA-256 和 Web 的构建 ID。每项 `performance.latencyMs` 使用最近秩法输出 p50、p95、p99 和最大值，单位为毫秒。每轮 20 次的 p99 即最大值。`performance.epoch` 和 `performance.lastEventId` 记录重启并重播后与历史快照核对过的代次和末条事件 ID。使用 `npm run test:performance -- --skip-build --slow-consumer` 在性能用例后追加一次真实暂停读取与重新快照，详见上文。该模式为故障注入关闭了临时实例的限流，报告不能用于默认限速基线。

发布前基准与候选各构建一次，随后使用 `--skip-build` 交替运行各三次，保留所有报告，将六个 `summary.json` 路径按顺序传给检查脚本。例如将报告另存到 `baseline/` 和 `candidate/` 后执行以下命令。

```sh
npm run check:performance -- baseline/1.json baseline/2.json baseline/3.json candidate/1.json candidate/2.json candidate/3.json
```

[检查脚本](scripts/check-performance.mjs)拒绝重复报告、环境或负载不一致、异常、清理或重启验证不完整的结果。每项比较三轮 p95 中位数，候选相对基准增加超过 30% 且绝对增加超过 5 毫秒时返回非零状态并阻止发布。两项阈值用于隔离本地计时抖动，不能推导公网延迟保证。

### 连接已有隔离实例运行基础十一项

Web 进程必须设置 `OPENGIT_WEB_DATA_SOURCE=remote`、对外 `WEB_ORIGIN` 和服务端可访问的 `OPENGIT_WEB_API_ORIGIN`。生产构建可以使用 HTTPS 反代提供 Web 入口，保留生产 Secure Cookie。Web 和测试进程都需要 OpenGit gRPC/TLS 配置。测试令牌通过权限为 `0600` 的文件读取。它必须是无 scope、无仓库限制、角色上限为 5 的非 service 个人令牌，用户自身的仓库角色仍由 OpenGit 检查。

```sh
OPENGIT_GRPC_TARGET=127.0.0.1:50051 \
OPENGIT_GRPC_TLS=true \
OPENGIT_GRPC_SERVER_NAME=localhost \
OPENGIT_GRPC_CA_FILE=../deploy/secrets/ca.crt \
OPENGIT_PLATFORM_TASK_TOKEN=... \
OPENGIT_TEST_TOKEN_FILE=/private/test/web.token \
OPENGIT_TEST_REPO=owner/name \
OPENGIT_TEST_URL=https://localhost:3010 \
OPENGIT_TEST_ALLOW_WRITES=1 \
OPENGIT_TEST_REQUIRE_LIVE=1 \
npx playwright test tests/integration.spec.ts --project=desktop --workers=1
```

基础写入验收仅用于可丢弃的隔离实例。测试会在当前账号下创建两个项目和一个仓库，并在指定仓库写入评论。用 `og` 和标准 Git 准备以下数据，再设置 `OPENGIT_TEST_ALLOW_WRITES=1`。这条路径不创建故障控制服务，不用于扩展恢复验收。完整十七套请使用上方一键入口，不向已有非临时实例添加控制入口。

| Fixture | 内容 |
| --- | --- |
| 默认分支 `main` | `README.md`，`src/example.txt` 为 `main branch content\n`，`docs/中文说明.md` 为 `真实 OpenGit 中文路径\n` |
| 第二分支 `feature/web-p0` | 保留中文文件，`src/example.txt` 改为 `feature branch content\n` |
| Issue #1 | 一个打开的 Issue，供浏览器与 API 评论写入和回读 |

可用 `OPENGIT_TEST_MAIN_REF`、`OPENGIT_TEST_ALTERNATE_REF`、`OPENGIT_TEST_ISSUE_NUMBER` 指定 fixture 的引用名和 Issue 编号。该命令仅运行桌面项目的基础十一项。`OPENGIT_TEST_REQUIRE_LIVE=1` 会在缺少上游、令牌、仓库或写入许可时直接失败，防止把跳过当成通过。

普通 fixture 回归无需真实实例，未配置上游和令牌时会跳过 live 套件。保留只读 smoke 时可省略 `OPENGIT_TEST_ALLOW_WRITES` 与 `OPENGIT_TEST_REQUIRE_LIVE`，需要专用 fixture 的代码、归档和写入场景会跳过。`OPENGIT_TEST_TOKEN` 仍可作为环境变量输入，但推荐令牌文件，避免将凭据放入命令历史。测试不会把个人令牌写入 Cookie、URL 或 BFF JSON，响应断言也不输出令牌值。

启用 TLS 时，`OPENGIT_GRPC_SERVER_NAME` 必须匹配证书中的 DNS 名称。使用 IP 作为 target 时仍应单独设置 DNS Server Name。生产环境禁止明文 gRPC。连接已有实例时，测试结束后需撤销临时 token，关闭隔离进程，并删除凭据和测试数据。一键入口自动执行这些步骤。

### 此前阶段验收与未覆盖边界

此前阶段使用 SQLite 和单 Web 副本，51 项真实验收全部通过、零跳过和零 flaky，P0.5 慢读项另在运行器中验证。该阶段复验、四令牌撤销及清理结果见[本地验收](../docs/validation.md)，本地报告不提交 Git。该阶段普通 fixture 与协议回归为 96 项通过、153 项 live opt-in 按预期跳过，不能用这些跳过代替真实验收。

此前 P0.5 阶段重建 Web 部署镜像，并在一次性 kind 集群完成九项真实验收，覆盖运行身份、只读根目录、PVC、浏览器登录、Pod 重建会话/游标恢复、SSE、上游故障摘流与恢复，以及同一应用镜像下的 Helm 配置升级和回滚。集群和临时凭据已清理。节点为 ARM64，工作负载为模拟运行的 AMD64 镜像，仅用于功能验收。该次 kind 验收未覆盖生产 Ingress、外部存储、PostgreSQL Web、多副本或跨应用版本升级，不能替代常驻集群对应版本的结果。

此前版本的实际 epoch 轮换、八条共享流全满和接近 int64 上限的真实事件已验收。暂停 TCP 读取后生成约 6500 至 7000 条真实评论，已触发队列溢出和 `resync_required`，上游流先于客户端恢复读取释放。最终重新快照的 7002 条事件无缺失、重复或乱序，新游标重连与真实新事件通过。该项仅覆盖真实小事件的项数溢出，字节上限单独由协议回归验证。

会话到期使用缩短到未来十秒的临时 deadline，随后等待真实时间到期，未完成当时默认的 12 小时全周期等待。长时压力、生产 Ingress 等边界仍未验收。以上历史结果不代表本批新增协作工作流已通过远端 CI 或完成集群升级，对应版本的最终结果见[验收记录](../docs/validation.md)和[集群指南](../docs/cluster.md)。
