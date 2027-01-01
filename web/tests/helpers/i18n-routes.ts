/**
 * [INPUT]: 所有 App Router 页面的代表性短地址，含系统配置和议题、合并请求、发布的独立新建页。
 * [OUTPUT]: 代码统计、提交历史与差异、星标仓库、导入、公开个人资料、组织设置四页、项目、知识协作、界面与通知、个人 SSH 密钥、凭证管理、双语及三视口冒烟的显式路由覆盖清单。
 * [POS]: 新增页面时由覆盖测试要求同步登记。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const i18nRoutes = [
  ["(app)/page.tsx", "/"],
  ["(app)/explore/page.tsx", "/explore"],
  ["(app)/stars/page.tsx", "/stars"],
  ["(app)/search/page.tsx", "/search"],
  ["(app)/[owner]/page.tsx", "/alice"],
  ["(app)/[owner]/page.tsx", "/infra"],
  ["(app)/[owner]/page.tsx", "/infra?tab=members"],
  ["(app)/[owner]/page.tsx", "/infra?tab=settings"],
  ["(app)/[owner]/page.tsx", "/infra?tab=notifications"],
  ["(app)/[owner]/[repo]/page.tsx", "/alice/demo"],
  ["(app)/[owner]/[repo]/stats/page.tsx", "/alice/demo/stats"],
  ["(app)/[owner]/[repo]/commits/page.tsx", "/alice/demo/commits"],
  ["(app)/[owner]/[repo]/commit/[oid]/page.tsx", "/alice/demo/commit/9f3a1c2111111111111111111111111111111111"],
  ["(app)/[owner]/[repo]/tree/[[...path]]/page.tsx", "/alice/demo/tree/crates/core/src/activity.rs"],
  ["(app)/[owner]/[repo]/issues/page.tsx", "/alice/demo/issues"],
  ["(app)/[owner]/[repo]/issues/[number]/page.tsx", "/alice/demo/issues/42"],
  ["(app)/[owner]/[repo]/(p1)/pulls/page.tsx", "/alice/demo/pulls"],
  ["(app)/[owner]/[repo]/(p1)/pulls/[number]/page.tsx", "/alice/demo/pulls/43"],
  ["(app)/[owner]/[repo]/(p1)/releases/page.tsx", "/alice/demo/releases"],
  ["(app)/[owner]/[repo]/(p1)/releases/[...tag]/page.tsx", "/alice/demo/releases/v1.7.2"],
  ["(app)/[owner]/[repo]/tags/page.tsx", "/alice/demo/tags"],
  ["(app)/[owner]/[repo]/forum/page.tsx", "/alice/demo/forum"],
  ["(app)/[owner]/[repo]/forum/[topic]/page.tsx", "/alice/demo/forum/1"],
  ["(app)/[owner]/[repo]/wiki/page.tsx", "/alice/demo/wiki"],
  ["(app)/[owner]/[repo]/wiki/[...path]/page.tsx", "/alice/demo/wiki/Home"],
  ["(app)/[owner]/[repo]/settings/page.tsx", "/alice/demo/settings?tab=access"],
  ["(app)/notifications/page.tsx", "/notifications"],
  ["(app)/(p1)/organizations/page.tsx", "/organizations"],
  ["(app)/(p1)/organizations/new/page.tsx", "/organizations/new"],
  ["(app)/(p1)/admin/health/page.tsx", "/admin/health"],
  ["(app)/(p1)/admin/settings/page.tsx", "/admin/settings"],
  ["(app)/(p1)/admin/mail/page.tsx", "/admin/mail"],
  ["(app)/(p1)/admin/organizations/page.tsx", "/admin/organizations"],
  ["(app)/(p1)/admin/projects/page.tsx", "/admin/projects"],
  ["(app)/(p1)/admin/operations/page.tsx", "/admin/operations"],
  ["(app)/(p1)/admin/users/page.tsx", "/admin/users"],
  ["(app)/(p1)/projects/page.tsx", "/projects"],
  ["(app)/(p1)/projects/[project]/page.tsx", "/projects/00000000000040008000000000000001"],
  ["(auth)/login/page.tsx", "/login"],
  ["(auth)/register/page.tsx", "/register"],
  ["(auth)/activate/page.tsx", "/activate"],
  ["(auth)/forgot-password/page.tsx", "/forgot-password"],
  ["(auth)/reset-password/page.tsx", "/reset-password"],
  ["(auth)/verify-email/page.tsx", "/verify-email"],
  ["(app)/account/preferences/page.tsx", "/account/preferences"],
  ["(app)/account/interface/page.tsx", "/account/interface"],
  ["(app)/account/notifications/page.tsx", "/account/notifications"],
  ["(app)/account/security/page.tsx", "/account/security"],
  ["(app)/account/ssh-keys/page.tsx", "/account/ssh-keys"],
  ["(app)/account/tokens/page.tsx", "/account/tokens"],
  ["(app)/account/audit/page.tsx", "/account/audit"],
] as const;
// 演示模式下只重定向的页面，校验最终页面的地址和语言。
export const redirectRoutes = [
  ["(app)/(p1)/admin/organizations/[org]/page.tsx", "/admin/organizations/infra", "/login"],
] as const;
// 写入页面在 fixture 模式拒绝访问，由真实 TLS 双语验收验证交互。
export const liveOnlyRoutes = [
  ["(app)/new/import/page.tsx", "/new/import"],
  ["(app)/account/credentials/page.tsx", "/account/credentials"],
  ["(app)/new/page.tsx", "/new"],
  ["(app)/[owner]/[repo]/issues/new/page.tsx", "/alice/demo/issues/new"],
  ["(app)/[owner]/[repo]/(p1)/pulls/new/page.tsx", "/alice/demo/pulls/new"],
  ["(app)/[owner]/[repo]/(p1)/releases/new/page.tsx", "/alice/demo/releases/new"],
] as const;
