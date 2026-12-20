---
title: "OpenGit Web 双语、个人语言偏好与异步点阵字体"
type: feat
status: in_progress
date: 2026-12-20
revision: 2
---

<!--
[INPUT]: 用户确认的简体中文与英语首批范围、浏览器语言默认、个人设置和异步 Fusion Pixel 字体需求，以及当前 Web、身份和数据迁移实现。
[OUTPUT]: 语言解析、账号持久化、全站双语、点阵等宽字体、异步加载和可观察验收的实施计划。
[POS]: 已授权实施和提交推送部署的需求、实现步骤与验收门槛，实际完成证据在文末更新。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# OpenGit Web 双语与点阵字体实施计划

## 目标

Web 首批完整支持简体中文和英语。首次访问按浏览器语言展示，登录用户可在个人设置中保存语言选择。界面使用 Fusion Pixel 比例版，代码与终端使用经过网格验证的点阵等宽版。页面先用系统字体显示并可操作，字体在浏览器后台加载，成功后替换。

实施顺序为语言基础、账号偏好、全站文案、字体、综合验收。先完成可观察的双语用户路径，再替换字体并验证排版。

用户随后授权按本计划实施，测试通过后提交、推送并部署到既有集群。当前已实现语言、本人偏好、全站词典和字体，综合验收与交付进度见文末。

## 一、已确认需求和范围

- 首批语言为 `zh-CN` 与 `en`，保留增加其他词典及地区字形的结构。
- 个人偏好为 `auto`、`zh-CN`、`en`。`auto` 按每次请求的浏览器语言解析，不保存推导结果。
- 覆盖当前 Web 已有页面和可见状态，包含认证、账户、仓库、Issue、MR、Release、组织、通知、Admin、搜索、错误、空态、加载和无障碍文案。
- 翻译系统生成的通知和活动描述。用户名、仓库名、Issue 标题及正文、README、代码、提交信息、标签名等用户内容保持原文。
- Rust 和 `og` 只增加账号偏好所需契约与存储。CLI 提示、服务器日志、gRPC 状态及机器字段不纳入首批翻译。
- 不增加语言 URL 前缀，保留现有仓库链接、查询参数、通知深链、API 与 SSE 地址。
- 沿用现有身份、授权、CSRF、TLS、审计及会话边界。语言选择不参与管理员授权或仓库授权。
- 不创建本机常驻测试环境。可以沿用现有 runner 创建并清理一次性回环实例，用于非跳过验收。
- 不自动翻译用户内容，不引入外部翻译服务或字体 CDN。
- 单文件上限 800 行。业务文件按项目约定维护中文 INPUT、OUTPUT、POS、PROTOCOL 文件头及目录地图。

## 二、当前源码依据

| 当前实现 | 计划影响 |
|---|---|
| `web/app/layout.tsx` 固定 `lang="en"`，引入 IBM Plex Mono 和 Pixelify Sans 的 Latin 字体 | 根布局读取请求语言并提供统一翻译上下文，移除旧字体导入 |
| `web/app/globals.css` 的正文和 code/pre/kbd 共用等宽栈 | 分离界面比例字体、标题和代码等宽字体 |
| `web/components/code-viewer.tsx` 的源码区为 13px，MR diff 为 12px | 对代码区单独验收原生 12px，允许正常浏览器放大与横向滚动 |
| `web/app/(auth)/account/security/page.tsx` 仅提供改密 | 新增独立个人偏好页，保留原安全路由 |
| `Profile(User)` 兼有公开资料读取与本人 display 更新 | 不向 Profile/ListUsers 投影私人语言偏好 |
| `web_sessions` 记录有空闲和绝对期限 | 不将会话或 localStorage 作为跨设备偏好权威数据 |
| `prefs` 保存按仓 star/watch/mute | 账号语言使用独立表，避免改变仓库偏好语义 |
| 数据库当前格式为 13，按顺序执行迁移并校验历史摘要 | 只追加新迁移到格式 14，不改已发布基线及脚本 |
| `snapshot.rs` 使用固定表清单做跨引擎传输 | 新增表进入整库快照，避免备份恢复后丢失语言 |
| 真实 runner 目前固定六套、至少 51 项且零跳过 | 新增真实偏好套件并显式更新 runner 检查，不降低原门槛 |

## 三、语言与渲染设计

### 3.1 技术选择

采用 `next-intl`，使用现有 Next.js 15 App Router 的无语言路径模式。实现时核对兼容版本并锁定依赖。使用请求级配置、Server/Client 共用消息和 ICU 参数/复数，避免为每个组件自行实现翻译状态。

建议新增以下职责边界。

| 文件 | 职责 |
|---|---|
| `web/i18n/config.ts` | 支持语言、偏好类型、默认值和类型守卫 |
| `web/i18n/resolve.ts` | 不访问网络的 Accept-Language 解析与协商 |
| `web/i18n/request.ts` | 请求级有效会话、本人偏好、语言、消息、统一 now/timeZone |
| `web/i18n/errors.ts` | 将稳定 BFF 错误码映射为可翻译消息 |
| `web/messages/en/*.json`、`web/messages/zh-CN/*.json` | 按 common/auth/account/repository/issues/reviews/releases/notifications/admin/directory 等领域拆词典 |
| `web/lib/account/preferences.ts` | 本人偏好读取/保存及其最小投影 |
| `web/components/account/language-form.tsx` | 设置表单、保存状态和失败重试 |

### 3.2 解析优先级

1. 有效登录账号保存了 `zh-CN` 或 `en`，使用账号偏好。
2. 账号为 `auto` 或未登录，协商请求 `Accept-Language`。
3. 没有可用匹配时使用英语。

服务器先决定语言，同一结果驱动 `<html lang>`、metadata、Server Components 和 Client provider。首屏不等 hydration 后再用 `navigator.language` 翻转。浏览器正常会在请求头中携带语言偏好，测试直接控制 header 与 browser context locale。

首批不需要语言 Cookie。真实模式每次请求直接读取账号权威偏好，使用请求级复用避免同一渲染重复访问上游，不使用跨请求全局用户缓存；fixture 模式从浏览器语言与明确的演示偏好解析，不初始化真实会话数据库或调用未配置的 gRPC。跨设备及其他标签页在下一次导航或刷新时生效，不增加语言同步 SSE。

浏览器协商规则明确如下。

- 按 `q` 降序、原始顺序处理，`q=0` 排除，大小写不敏感。
- `en` 及其地区变体匹配 `en`；`zh`、`zh-CN`、`zh-SG`、`zh-Hans` 及其地区变体匹配 `zh-CN`。
- 首批没有繁体词典，`zh-Hant`、`zh-TW`、`zh-HK`、`zh-MO` 继续寻找浏览器后续语言，否则回退英语，不把繁体标签无条件解释为简体。
- 缺失、空值、畸形 tag/q、全为不支持语言和通配符最终回退英语。边界输入有测试，不将任意请求值插入动态模块路径。

`auto` 只存在于偏好层，翻译 provider 永远接收具体语言。

### 3.3 格式与错误边界

- ICU 参数插入用户名、数量、分支和编号，禁止拼接英语片段或后缀 `s`。
- 日期与相对时间按当前语言显示。首期沿用明确的 UTC 时区，并在必要处标明 UTC，服务端与客户端使用同一 `now`。时区个人偏好不扩大到本批。
- 保持 int64 字符串和 BigInt。管理员计数可以本地化分隔符，不先转 Number。
- BFF 保留稳定的 `error.code`、requestId、HTTP 状态和既有 envelope。浏览器从码和受控场景选择翻译，不展示上游内部文本。
- SSE action、游标、epoch、数字 ID 和错误码保持机器格式。活动/通知保存结构化 actor/action/number/created，在展示层翻译，切换语言不依赖重新生成历史记录。
- 未知 action 使用安全通用文案，可以附原始 action 标识。禁止把任意 action 当词典键或输出未脱敏 detail。
- 404、路由错误、根级异常和加载状态纳入语言回归。翻译上下文自身失败时提供最小英语兜底，避免错误边界再次请求已失败的偏好服务。
- 偏好上游暂不可用时，普通页面语言可按浏览器降级，不改变原页面认证处理。设置页明确显示加载/保存失败，禁止把失败伪装成数据库 `auto` 或回写覆盖。

## 四、本人语言偏好与个人设置

### 4.1 领域契约

新增独立本人接口，调用者身份只取已认证上下文，不接收 `login`。

```proto
rpc GetUserPreferences(Empty) returns (UserPreferences);
rpc UpdateUserPreferences(UserPreferences) returns (UserPreferences);

message UserPreferences {
  string language = 1;
}
```

允许值为 `auto`、`zh-CN`、`en`。缺少数据库记录时读为 `auto`。写入空值、未知标签和超长值返回 INVALID_ARGUMENT。读写均复用 `c.unrestricted()`，拒绝仓库受限、service 和 scope 受限令牌，普通完整账号与管理员均可修改自己。

新表采用共同 SQL 方言。

```sql
CREATE TABLE user_preferences(
  login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'auto'
);
```

支持值由领域层验证，避免以后增加词典时只因枚举 CHECK 约束再次重建表。未知存储值按数据错误处理，客户端不静默宣称保存成功。

迁移追加 `crates/core/src/user_preferences.sql` 到 STEPS 尾部，格式从 13 到 14。TABLES 将 `user_preferences(login,language)` 放到 principals 后；不加入单仓导出和单仓恢复。

### 4.2 BFF 与页面

新增 `GET/PATCH /api/account/preferences`。

```json
{"data":{"language":"auto","resolvedLanguage":"zh-CN"}}
```

PATCH 仅接受如下结构，严格拒绝多余字段。

```json
{"language":"zh-CN"}
```

- GET 要求有效 session，响应 private/no-store。
- PATCH 要求有效 session、同源 Origin、CSRF、限定体积 JSON 和允许值校验。
- response 继续使用项目既有 requestId/envelope，无 token、数据库连接或内部错误详情。
- 保存上游回读后才显示成功，并执行当前路由刷新，保持 path/query/hash。
- 保存失败保留用户选择，显示重试；重复提交期间禁用保存，避免过时响应覆盖新选择。
- `/account/preferences` 使用现有独立账户页面模式，不为个人设置强制加载仓库和通知。
- 账户菜单增加“个人设置 / Personal settings”，页面提供“语言 / Language”和“账户安全 / Account security”导航，保留 `/account/security`。
- 语言选项显示“跟随浏览器 / Follow browser”、`简体中文`、`English`，切换后仍容易找到原选项。
- fixture 模式使用明确标识的演示设置，不能把浏览器演示状态当作真实账号保存验收。

## 五、Fusion Pixel 与等宽字体

### 5.1 默认选择

- 界面与中文标题采用 **Fusion Pixel 12px proportional zh-Hans**，支持的西文字形也统一使用同家族。
- 代码、diff、终端命令、SHA 和需要对齐的表格区域采用 **Fusion Pixel 12px monospaced zh-Hans**。
- 不因英语界面就遗漏中文字体，英语用户也可能阅读中文 Issue 和代码注释。保留系统 CJK 与 emoji 回退。
- 首期只接入所选地区的 proportional / monospaced 两种模式，实际按所需 Unicode 分片加载，不预取所有语言和尺寸。
- 去除 IBM Plex Mono、Pixelify Sans 的运行时导入与不再使用的依赖。源码区通过独立字体 token 明确使用等宽栈。
- 普通长文本沿用现有 14px 可读字号，实际验收像素缩放效果；不把所有内容压为 12px。导航标签可用原生 12px，标题优先 24/36/48px。
- 源码区将现有 13px 与原生 12px 做样张对照。计划默认 12px，行高独立设定，允许浏览器缩放和横向滚动。若实测阅读不合格，保留可读字号并记录缩放取舍，不以像素整齐压过可访问性。
- 正文不做全局字距补偿。代码关闭 kerning/合字和额外 letter-spacing，显式设 `tab-size: 4`，不改原文、复制内容或换行。
- Fusion 作用域设置 `font-synthesis: none`，禁止合成粗体和斜体，不将常规字体声明为覆盖 100–900 的可变字体。逐处处理现有 600/strong/em，保留语义，通过颜色、边框或其他可读方式表达强调。

### 5.2 等宽候选核验依据

| 字体 | 官方基础尺寸 | 实测度量与限制 | 计划决定 |
|---|---|---|---|
| Fusion Pixel 12 monospaced | 12px | UPM 1200；ASCII advance 600，所查中文/全角标点 1200；本次单份 WOFF2 为 689,044 bytes | 首批默认，半宽/全宽同源且匹配 UI 字模 |
| Departure Mono | 11px 整数倍 | 原生 ASCII 为 7px，缺少汉字；同一 12px CSS 字号下与 Fusion 字宽不匹配 | 保留英文专项候选，不作为中英文混排代码默认 |
| GNU Unifont | 16px | 8/16 双宽，BMP 覆盖更广，字号与视觉密度变化较大 | Fusion 清晰度验收未达标时的备选 |
| Cozette | 6×13 包围框 | 符号丰富，中文覆盖不足，作者提示矢量版存在跨平台渲染限制 | 首批不采用 |

以上为字体文件度量和官方文档核验，不等于浏览器视觉验收。严格 1∶2 只承诺所用字体支持的常规半宽/全宽字符，不承诺任意 emoji、组合字符和缺字回退都占固定格。

Fusion proportional 本次完整单份 WOFF2 为 694,824 bytes，两个完整文件合计约 1.32 MiB。仅作初始体积依据，不能当作优化后首屏传输预算。

### 5.3 异步加载

采用本地自托管的 WOFF2 和显式 `@font-face`。在 `web/app/fonts.css` 定义 `font-display: swap`，不添加字体 preload，不等待 `document.fonts.ready`、字体 fetch 或脚本回调后才渲染页面。

浏览器首次使用对应字符时自行下载字体。系统字体先展示，下载成功后替换；下载失败、离线或被阻断时继续使用系统回退，不新增字体 loading 页面。`swap` 仍可能有平台定义的极短阻塞期，验收以受控延迟下首屏可读可操作为准，不承诺所有平台零毫秒切换。

```css
@font-face {
  font-family: "OpenGit Fusion UI";
  src: url("/fonts/fusion-pixel/fusion-ui-latin.woff2") format("woff2");
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  unicode-range: U+0000-00FF;
}
```

该片段定义 Latin 分片的加载契约。生成步骤输出实际分片与带内容摘要的最终文件名，并同步生成全部 font-face 声明。

实施时将两种模式按相同 Unicode 范围生成 Latin/common 与 CJK 分片，保留固定 release 原字库支持的全部码点并验证分片并集，浏览器按内容请求，避免每页下载两个完整字库。不得只按当前界面文案裁剪，用户文本需要额外汉字。

- `web/public/fonts/fusion-pixel/` 保存固定版本 WOFF2、OFL 和来源/摘要清单。
- `web/scripts/build-fonts.py` 记录可重复的分片生成，工具版本固定，普通 npm build 使用已提交资产，不临时联网拉上游字体。
- 缓存使用带内容摘要的文件名。配置静态资产缓存前校验响应头与更新失效行为，不给可变文件名设置永久 immutable。
- 实测各分片体积、实际路由字体请求数与字体替换后的 CLS，避免凭文件总大小宣称首屏优化完成。
- 字体替换相关 CLS 在代表路由的受控测试中目标不高于 0.1，若超过则调整字号、行高和回退度量并复验，不隐藏或延迟正文规避。

## 六、实施单元与验收步骤

各单元先添加能复现缺口的测试，再实现，再重跑相同检查。以下清单用于逐项核对实施与实际验收。

### 单元 1　语言基础与首屏一致性

涉及 `web/package.json`、lockfile、`web/next.config.ts`、`web/i18n/`、`web/messages/`、`web/app/layout.tsx` 和新增 `web/tests/i18n-resolve.spec.ts`、`web/tests/i18n.spec.ts`。

接口统一如下。

```ts
export type Locale = "en" | "zh-CN";
export type LanguagePreference = "auto" | Locale;
export function resolveBrowserLocale(value: string | null): Locale;
export function resolveLocale(preference: LanguagePreference, acceptLanguage: string | null): Locale;
```

- [ ] 添加语言协商表驱动测试，包含优先级、q=0、坏输入和繁体回落。

```ts
for (const [header, expected] of [
  ["en;q=0.4,zh-CN;q=0.9", "zh-CN"],
  ["zh-Hans-SG,en;q=0.8", "zh-CN"],
  ["zh-TW,en;q=0.8", "en"],
  ["zh-TW,zh-CN;q=0.7", "zh-CN"],
  ["zh-CN;q=0,en;q=1", "en"],
  ["fr-FR", "en"],
  [null, "en"],
] as const) {
  test(`browser locale ${header}`, () => {
    expect(resolveBrowserLocale(header)).toBe(expected);
  });
}
test("account selection wins", () => {
  expect(resolveLocale("en", "zh-CN")).toBe("en");
  expect(resolveLocale("auto", "zh-CN")).toBe("zh-CN");
});
```

- [ ] 接入 next-intl 请求配置、根布局与一条纵向路径，先完成登录页和共享导航。
- [ ] 用直接 HTTP GET 检查首次 HTML 的 `lang` 和中文文案，再检查 hydration 无 mismatch。增加不同语言交替请求，证明缓存没有串用。
- [ ] 运行 `npm run typecheck`、`npm run lint`、`npm run build` 和 `npx playwright test tests/i18n-resolve.spec.ts tests/i18n.spec.ts --project=desktop`。

### 单元 2　真实账号偏好与设置页

新增 `crates/core/src/user_preferences.rs`、`user_preferences.sql`、`tests/scenarios/user_preferences.rs`；修改 `proto/opengit.proto`、`crates/core/src/lib.rs`、`rpc.rs`、`migrations.rs`、`snapshot.rs`、`tests/journeys.rs`、`tests/scenarios/hosting.rs`。

Web 新增 `web/app/api/account/preferences/route.ts`、`web/app/(auth)/account/preferences/page.tsx`、`web/components/account/language-form.tsx`、`web/lib/account/preferences.ts` 和 `web/tests/preferences-live.spec.ts`。修改 `web/lib/opengit/grpc.ts`、`contracts.ts`、`service.ts`、请求语言解析和账号菜单。

- [ ] 真实 gRPC 测试先断言无记录返回 auto、更新后回读、重启后保持、两身份互不影响，以及所有受限令牌和非法语言被拒绝。
- [ ] 实现仅本人 RPC、新迁移和 snapshot 固定表登记。更新升级测试中的格式/迁移计数和历史降级 fixture 的新表清理，保持迁移失败后可重试。
- [ ] 测试整库及跨引擎恢复后偏好保持，单仓恢复不覆盖个人偏好。
- [ ] 实现严格 BFF GET/PATCH 和个人设置表单，首次渲染读取真实偏好，保存成功后刷新当前页面。
- [ ] 真实 Web 验证账号 A 保存中文，独立 context 使用英语浏览器再次登录 A 仍中文；账号 B 不继承 A，auto 在两个 context 跟随各自浏览器。
- [ ] 验证 401/403、缺 CSRF、跨源、多余 login 字段、未知语言、超限 JSON、上游读取/保存失败、草稿保留和重复提交。
- [ ] 运行 `cargo test --locked --test journeys user_preferences`、`cargo test --locked --test journeys hosting`，随后完整真实 runner；PostgreSQL 和双向恢复纳入现有 `packaging/check-postgres.sh`。

### 单元 3　全站双语覆盖

涉及 `web/app/` 所有现有页面及状态、`web/components/`、`web/lib/notifications.ts`、`web/lib/opengit/data-source.ts`、领域显示适配器和 `web/components/admin/format.ts`。

新增 `web/scripts/check-i18n.mjs`，检查词典键、ICU 参数/复数完整性和页面覆盖清单。新增脚本 `npm run check:i18n` 并纳入 CI。

- [ ] 先建立当前路由及关键状态清单，按 common/auth/account/repository/issues/reviews/releases/notifications/admin/directory 分配消息域。
- [ ] 逐域迁移标题、菜单、短导航、按钮、表单校验、工具提示、aria-label、搜索无结果、空态、失败重试和 metadata；不保留硬编码英语拼接。
- [ ] 通知、活动和 SSE 状态采用结构化数据在展示层翻译；切换语言重新渲染已有记录，保留游标、撤权和队列语义。
- [ ] 将 fixture 的系统生成相对时间与状态拆为结构化值，用户样例正文保留；真实数据不存本地化后的展示文本。
- [ ] 日期、复数、人数和管理员 BigInt 格式加入测试。两词典键集合一致，缺键、参数不一致和非法 ICU 使 CI 失败。
- [ ] 既有英语回归显式固定 `locale: "en"`，自建 browser context 也显式指定，避免测试机器语言导致随机失败。新增中文回归独立检查真实路径，不删除原英文断言以消除失败。
- [ ] 在 320/390/1440px 逐路由走中英文关键用户路径，检查长中文标签、菜单、通知、权限提示、表格、错误和空态无非预期横向溢出。代码区允许其设计内横向滚动。

### 单元 4　异步字体和代码网格

新增 `web/app/fonts.css`、`web/public/fonts/fusion-pixel/`、`web/scripts/build-fonts.py`、字体生成依赖锁和 `web/tests/fonts.spec.ts`。修改 `globals.css`、`layout.tsx`、`code-viewer.tsx`、MR diff 和命令展示组件，更新依赖和 Docker 静态资源检查。

- [ ] 固定 Fusion release 与源文件 SHA256，记录 proportional/monospaced 来源、OFL、字库覆盖和分片清单。生成资产保留版权许可，修改字体时遵守命名要求。
- [ ] 先写字体延迟/失败测试，在拦截字体响应时断言系统回退文本可见且导航/输入可操作，再放行响应断言字体成功使用。

```ts
test("font download does not gate interaction", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/*.woff2", async route => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByLabel("Username", { exact: true })).toBeEditable();
    await page.getByLabel("Username", { exact: true }).fill("font-check");
  } finally {
    release();
  }
});
```

该交互断言在真实认证模式运行并固定英语，fixture 登录页使用其对应可操作入口。成功时结合 FontFace loaded、固定字号下的 ASCII/中文度量和截图证明真实选字；失败时结合 error/abort、交互和文字截图验收。computed font-family 只报告声明栈，不能单独证明字体已使用；元素存在也不能证明回退文字已绘制。

- [ ] 应用 `font-display: swap`、无 preload 和系统回退栈，移除所有等待字体才渲染 UI 的依赖。补充 404、离线与请求 abort 场景；检查 `font-synthesis: none` 和现有 600/斜体强调已逐处处理。
- [ ] 生成并校验 Unicode 分片并集与固定原字库一致，新增罕见汉字/emoji 缺字回退样例，避免误删用户字符。
- [ ] 对可打印 ASCII 逐字测量 advance，证明等宽；检查 `AAAA`、`中文`、`ＡＢ` 的宽度相同，误差不超过浏览器亚像素允许范围。使用选区与复制检查原文保持。
- [ ] 对照 `0O`、`1lI`、引号、反引号、括号、制表符、中文注释、ASCII 图表和行号。跨字体切换后行号/代码保持逐行对应。
- [ ] Chromium、Firefox、WebKit 做桌面字体专项，DPR 1/2、移动触控视口与 100/125/150/200% 放大检查可读性、选区、滚动和裁切。设备像素比与页面 zoom 分别验证，不以缩放截图替代。
- [ ] 报告冷缓存实际字体请求、传输量、替换前后截图和字体相关 CLS。检查字体成功后确实切换、失败后持续可读，不能用可选加载永不切换替代需求。

### 单元 5　CI、完整验收与文档

修改 `.github/workflows/ci.yml`、`web/playwright.config.ts`、`web/package.json`、`web/scripts/test-integration.mjs`、相关目录地图、`web/README.md` 和 `docs/auth.md`。字体多引擎专项使用独立 `web/playwright.fonts.config.ts`，避免无意将已有整套回归扩大为三倍。追加实际结果到 `docs/validation.md`，保留既有历史证据。

- [ ] Web CI 运行 typecheck、lint、词典一致性、production build、probe、fixture、中英文 i18n、字体专项、容器和 Helm 校验。
- [ ] 新真实偏好套件加入 `test:integration`，将 runner 六套断言更新为显式七套清单，保留“所有发现项通过、零 skipped/unexpected/flaky”以及原 51 项不缩水的检查。
- [ ] 在现有 Rust 构建任务产物可用后增加隔离真实 Web 验收 CI job，复用 release 二进制，runner 使用 `--skip-build`，明确先构建 Web；保留普通 Web job 不依赖 Rust 的快速反馈。
- [ ] Linux Rust job 继续覆盖 SQLite、PostgreSQL、迁移、快照和跨引擎恢复，不用浏览器 fixture 测试替代真实账号持久化。
- [ ] 检查新增文档、文件头、L2 地图与根地图，不将计划内容写成已实现状态。
- [ ] 最终验收报告分开记录本地、CI、容器和真实集群状态。集群结果单独记录，不以本地或 CI 通过替代。

## 七、完成门槛

- [ ] 简体/英语首屏与 hydration 一致，没有先英文再中文的初始化切换；语言结果不会跨账号或请求缓存串用。
- [ ] 默认跟随浏览器，显式账号偏好跨刷新、登出重登、独立设备 context 和服务重启保持；auto 在不同设备解析不同语言且存储值始终 auto。
- [ ] 当前全部已落地页面的系统文案、可见错误和无障碍标签双语覆盖，用户原文与机器协议保持。
- [ ] 字体下载延迟、失败及离线时页面立即可读可交互；成功后 Fusion 实际生效，代码等宽测量和复制通过。
- [ ] 代表页面字体相关 CLS 达标，中英文三视口和字体多引擎专项有截图、网络与控制台证据。
- [ ] 原 51 项真实测试完整保留，新增偏好项零跳过；完整权限、通知和 SSE 恢复回归通过。
- [ ] SQLite/PostgreSQL 新迁移、失败重试、整库与跨引擎恢复通过，无账号偏好丢失。
- [ ] 无关 `notes.md`、`task_plan.md` 保持不变，未将临时凭据、token 或字体下载缓存纳入提交。

## 八、集群交付边界

用户已授权提交、推送与部署，目标为 `codehub-release`、API `10.169.1.237:6443` 的 `opengit` namespace，沿用 NodePort、本机反向代理和 Tailscale。

本功能涉及后端新增 RPC 和格式 14。发布前需要核验整库备份及恢复路径，先更新后端使旧 Web 继续工作，再更新 Web。字体放在 Web 镜像内，不改 PostgreSQL/PVC、TLS、Secrets 或入口路由。Web 可以回滚旧镜像；数据库升级后的后端回滚必须遵守版本兼容和备份恢复约束，不承诺直接用格式 13 二进制打开格式 14。

部署前须完成测试与配套备份，实际集群变更和验证结果记录于集群指南。

## 九、官方资料和未验证项

查阅日期为 2026-12-20。字体许可、度量和资产大小已核验；最终选择仍需完成本计划中的项目内视觉验收。

- [next-intl 无语言路径配置示例](https://github.com/amannn/next-intl/tree/main/examples/example-app-router-without-i18n-routing)
- [next-intl 请求配置与 Server/Client 一致性](https://next-intl.dev/docs/usage/configuration)
- [next-intl ICU 消息](https://next-intl.dev/docs/usage/translations)
- [Fusion Pixel 模式与地区字形](https://github.com/TakWolf/fusion-pixel-font)
- [Fusion Pixel 字体 OFL](https://github.com/TakWolf/fusion-pixel-font/blob/master/LICENSE-OFL)
- [Fusion 12px 等宽字符统计](https://github.com/TakWolf/fusion-pixel-font/blob/master/docs/info-12px-monospaced.md)
- [Departure Mono 原生字号与字体许可入口](https://github.com/rektdeckard/departure-mono)
- [GNU Unifont 网格、覆盖与许可](https://unifoundry.com/unifont/index.html)
- [Cozette 的 Web/矢量字体限制](https://github.com/the-moonwitch/Cozette)

实际本地测试、字体请求与 CLS、CI 和格式 14 集群发布证据在验收记录及下节更新，未测边界明确保留。


## 十、实施进度

用户已授权完整实施、测试、提交推送与集群部署。语言、账号偏好、21 个页面双语、异步 Fusion Pixel 字体和 CI 均已实现。2026-12-20 本地验收为 PostgreSQL 79 项、真实 TLS 57 项、字体 26 项、fixture 267 项和探针九类通过。详细证据与平台边界见[验收记录](../validation.md#web-中英双语本人偏好与异步字体)。

字体 mono 最终采用 Fusion Pixel 12px monospaced。代码保持原生 12px、源文和制表符。Chromium 已验证原生页面 zoom，Firefox/WebKit 原生 zoom 与系统剪贴板写入尚未验证。独立浏览器 context 验证了账号跨设备语义，另一台实体设备仍未验。

清单中的功能实现已完成，完整 CI 与集群验收状态在后续交付回读后更新。部署前已有在线 PostgreSQL 备份，并在独立临时 PostgreSQL 中实际还原核对格式 13 和数据表。停写后的数据库与应用卷配套备份将在实际升级前完成。
