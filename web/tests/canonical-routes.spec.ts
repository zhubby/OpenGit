/**
 * [INPUT]: Web 正式用户、组织、仓库、统计和访问权限路由。
 * [OUTPUT]: 正式路由可直接访问，旧权限页和历史短路径不再注册。
 * [POS]: 路由规范回归，防止兼容入口重新恢复。
 * [PROTOCOL]: 新增正式页面时同步更新 docs/web-routes.md 和显式路由清单。
 */

import { expect, test } from "@playwright/test";

const canonicalRoutes = [
  "/users/alice",
  "/orgs/infra",
  "/repos/alice/demo",
  "/repos/alice/demo/stats",
  "/repos/alice/demo/settings?tab=access",
] as const;

const retiredShortRoutes = [
  "/alice",
  "/infra",
  "/alice/demo",
  "/alice/demo/issues",
  "/alice/demo/stats",
  "/alice/demo/commits",
  "/alice/demo/commit/9f3a1c2111111111111111111111111111111111",
  "/alice/demo/tree/README.md",
  "/alice/demo/pulls",
  "/alice/demo/pulls/43",
  "/alice/demo/releases",
  "/alice/demo/releases/v1.7.2",
  "/orgs/alice",
  "/infra/members",
  "/infra/settings",
] as const;

test("canonical routes are direct and stable", async ({ page }) => {
  for (const route of canonicalRoutes) {
    expect((await page.goto(route))?.status(), route).toBe(200);
    await expect(page).toHaveURL(route);
  }
});

test("the removed repository access page returns 404 without redirecting", async ({ request }) => {
  expect((await request.get("/repos/alice/demo/access", { maxRedirects: 0 })).status()).toBe(404);
});

test("retired short routes are not registered", async ({ page }) => {
  for (const route of retiredShortRoutes) {
    expect((await page.goto(route))?.status(), route).toBe(404);
  }
});
