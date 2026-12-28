/**
 * [INPUT]: 当前所有 App Router page.tsx 与代表性的 fixture 参数。
 * [OUTPUT]: 代码统计、提交历史与差异、星标仓库、导入、公开个人资料、界面与通知、个人 SSH 密钥、凭证管理、双语及三视口冒烟的显式路由覆盖清单。
 * [POS]: 新增页面时由覆盖测试要求同步登记。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const i18nRoutes = [
  ["(app)/page.tsx", "/"],
  ["(app)/repos/page.tsx", "/repos"],
  ["(app)/stars/page.tsx", "/stars"],
  ["(app)/search/page.tsx", "/search"],
  ["(app)/users/[login]/page.tsx", "/users/alice"],
  ["(app)/repos/[owner]/[repo]/page.tsx", "/repos/alice/demo"],
  ["(app)/repos/[owner]/[repo]/stats/page.tsx", "/repos/alice/demo/stats"],
  ["(app)/repos/[owner]/[repo]/commits/page.tsx", "/repos/alice/demo/commits"],
  ["(app)/repos/[owner]/[repo]/commit/[oid]/page.tsx", "/repos/alice/demo/commit/9f3a1c2111111111111111111111111111111111"],
  ["(app)/repos/[owner]/[repo]/tree/[[...path]]/page.tsx", "/repos/alice/demo/tree/crates/core/src/activity.rs"],
  ["(app)/repos/[owner]/[repo]/issues/page.tsx", "/repos/alice/demo/issues"],
  ["(app)/repos/[owner]/[repo]/issues/[number]/page.tsx", "/repos/alice/demo/issues/42"],
  ["(app)/repos/[owner]/[repo]/(p1)/pulls/page.tsx", "/repos/alice/demo/pulls"],
  ["(app)/repos/[owner]/[repo]/(p1)/pulls/[number]/page.tsx", "/repos/alice/demo/pulls/43"],
  ["(app)/repos/[owner]/[repo]/(p1)/releases/page.tsx", "/repos/alice/demo/releases"],
  ["(app)/repos/[owner]/[repo]/(p1)/releases/[tag]/page.tsx", "/repos/alice/demo/releases/djEuNy4y"],
  ["(app)/repos/[owner]/[repo]/(p1)/access/page.tsx", "/repos/alice/demo/access"],
  ["(app)/notifications/page.tsx", "/notifications"],
  ["(app)/(p1)/orgs/page.tsx", "/orgs"],
  ["(app)/(p1)/orgs/new/page.tsx", "/orgs/new"],
  ["(app)/(p1)/orgs/[org]/page.tsx", "/orgs/infra"],
  ["(app)/(p1)/orgs/[org]/members/page.tsx", "/orgs/infra/members"],
  ["(app)/(p1)/orgs/[org]/settings/page.tsx", "/orgs/infra/settings"],
  ["(app)/(p1)/admin/health/page.tsx", "/admin/health"],
  ["(app)/(p1)/admin/mail/page.tsx", "/admin/mail"],
  ["(app)/(p1)/admin/organizations/page.tsx", "/admin/organizations"],
  ["(app)/(p1)/admin/projects/page.tsx", "/admin/projects"],
  ["(auth)/login/page.tsx", "/login"],
  ["(auth)/register/page.tsx", "/register"],
  ["(auth)/activate/page.tsx", "/activate"],
  ["(app)/account/preferences/page.tsx", "/account/preferences"],
  ["(app)/account/interface/page.tsx", "/account/interface"],
  ["(app)/account/notifications/page.tsx", "/account/notifications"],
  ["(app)/account/security/page.tsx", "/account/security"],
  ["(app)/account/ssh-keys/page.tsx", "/account/ssh-keys"],
  ["(app)/account/audit/page.tsx", "/account/audit"],
] as const;
// 演示模式下只重定向的页面，校验最终页面的地址和语言。
export const redirectRoutes = [
  ["(app)/(p1)/admin/organizations/[org]/page.tsx", "/admin/organizations/infra", "/login"],
] as const;
// 写入页面在 fixture 模式拒绝访问，由真实 TLS 双语验收验证交互。
export const liveOnlyRoutes = [
  ["(app)/repos/import/page.tsx", "/repos/import"],
  ["(app)/account/credentials/page.tsx", "/account/credentials"],
  ["(app)/repos/new/page.tsx", "/repos/new"],
  ["(app)/repos/[owner]/[repo]/settings/page.tsx", "/repos/alice/demo/settings"],
  ["(app)/repos/[owner]/[repo]/issues/new/page.tsx", "/repos/alice/demo/issues/new"],
] as const;
