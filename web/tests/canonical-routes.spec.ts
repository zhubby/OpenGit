/**
 * [INPUT]: Web 个人、组织设置三页、仓库和各级详情的 GitHub 风格短路由。
 * [OUTPUT]: 验证短地址直达与站内链接统一，旧前缀、独立权限页、设置中的 Git 标签及旧发布编码无跳转返回 404。
 * [POS]: 路由规范回归，防止恢复兼容入口。
 * [PROTOCOL]: 新增正式页面时同步更新 docs/web-routes.md 和显式路由清单。
 */

import { expect, test } from "@playwright/test";

const canonicalRoutes = [
  "/",
  "/explore",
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
  "/alice/demo/tags",
  "/alice/demo/settings?tab=access",
] as const;

const retiredRoutes = [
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
    "/~alice", "/~alice/demo", "/Alice", "/alice/Demo",
    "/alice?tab=settings", "/alice?tab=notifications", "/infra?tab=unknown",
    "/infra?tab=members&tab=settings", "/infra?tab=notifications&tab=notifications",
  ]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
  }
});
