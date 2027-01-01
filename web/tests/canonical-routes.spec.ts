/**
 * [INPUT]: Web 个人、组织设置、按所有者限定的项目列表、系统邮箱分区、仓库和各级详情的 GitHub 风格短路由。
 * [OUTPUT]: 验证短地址直达与站内链接统一，旧前缀、独立权限页、设置别名、已移除的片段功能、未知样例及旧发布编码无跳转返回 404。
 * [POS]: 路由规范回归，防止恢复兼容入口。
 * [PROTOCOL]: 新增正式页面时同步更新 docs/web-routes.md 和显式路由清单。
 */

import { expect, test } from "@playwright/test";

const canonicalRoutes = [
  "/",
  "/explore",
  "/admin/settings?section=mail",
  "/organizations",
  "/organizations/new",
  "/alice",
  "/infra",
  "/infra?tab=members",
  "/infra?tab=settings",
  "/infra?tab=notifications",
  "/infra/opengit-docs",
  "/alice/demo",
  "/alice/demo/stats",
  "/alice/demo/commits",
  "/alice/demo/commit/9f3a1c2111111111111111111111111111111111",
  "/alice/demo/tree",
  "/alice/demo/tree/crates/core/src/activity.rs?ref=fix%2Fstream-retry#L2",
  "/alice/demo/issues?state=closed",
  "/alice/demo/issues/42",
  "/alice/demo/pulls",
  "/alice/demo/pulls/43",
  "/alice/demo/releases",
  "/alice/demo/releases/v1.7.2",
  "/projects",
  "/projects?owner=alice",
  "/projects?owner=studio&closed=1",
  "/projects/00000000000040008000000000000001",
  "/alice/demo/forum",
  "/alice/demo/forum/1",
  "/alice/demo/wiki",
  "/alice/demo/wiki/Home",
  "/alice/demo/tags",
  "/alice/demo/settings?tab=access",
] as const;

const retiredRoutes = [
  "/admin/mail",
  "/users",
  "/users/alice",
  "/orgs",
  "/orgs/new",
  "/orgs/infra",
  "/orgs/infra/members",
  "/orgs/infra/settings",
  "/repos",
  "/repos/new",
  "/repos/import",
  "/repos/alice/demo",
  "/repos/alice/demo/stats",
  "/repos/alice/demo/commits",
  "/repos/alice/demo/commit/9f3a1c2111111111111111111111111111111111",
  "/repos/alice/demo/tree/crates/core/src/activity.rs?ref=main",
  "/repos/alice/demo/issues?state=closed",
  "/repos/alice/demo/issues/42",
  "/repos/alice/demo/pulls/43",
  "/repos/alice/demo/releases/djEuNy4y",
  "/repos/alice/demo/tags",
  "/alice/demo/settings?tab=tags",
  "/alice/demo/settings?tab=general",
  "/alice/demo/snippets",
  "/alice/demo/snippets/1",
  "/api/snippets",
  "/api/snippets/1",
  "/api/snippets/1/versions",
  "/projects/fixture-roadmap",
  "/alice/demo/forum/fixture-topic",
  "/repos/alice/demo/settings?tab=access",
  "/repos/alice/demo/access",
  "/alice/demo/access",
  "/alice/demo/releases/djEuNy4y",
] as const;

for (const route of canonicalRoutes) {
  test(`canonical routes are direct and stable at ${route}`, async ({ page }) => {
    const response = await page.goto(route);
    expect(response?.status()).toBe(200);
    expect(response?.request().redirectedFrom()).toBeNull();
    await expect(page).toHaveURL(route);
    for (const prefix of ["/users", "/orgs", "/repos"]) {
      await expect(page.locator(`a[href="${prefix}"], a[href^="${prefix}/"], a[href^="${prefix}?"]`)).toHaveCount(0);
    }
  });
}

test("retired routes return 404 without redirecting", async ({ request }) => {
  for (const route of retiredRoutes) {
    const response = await request.get(route, { maxRedirects: 0 });
    expect(response.status(), route).toBe(404);
    expect(response.headers().location, route).toBeUndefined();
  }
});

test("noncanonical spellings and invalid owner tabs return 404", async ({ request }) => {
  for (const path of [
    "/projects?owner=", "/projects?owner=alice&owner=studio", "/projects?owner=alice&closed=2",
    "/projects?owner=bob", "/projects?owner=..", "/projects?owner=Alice",
    "/projects/demo", "/projects/00000000000040008000000000000002", "/projects/studio%2FRoadmap",
    "/alice/demo/wiki/Missing", "/alice/demo/wiki/Guide%2FHome", "/alice/terminal-ui/wiki/Home",
    "/alice/demo/forum/2", "/alice/demo/forum/01", "/alice/demo/forum/9223372036854775808",
    "/alice/terminal-ui/forum/1", "/alice/demo/settings?tab=access&tab=access",
    "/~alice", "/~alice/demo", "/Alice", "/alice/Demo",
    "/alice?tab=settings", "/alice?tab=notifications", "/infra?tab=unknown",
    "/infra?tab=members&tab=settings", "/infra?tab=notifications&tab=notifications",
  ]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
  }
});
