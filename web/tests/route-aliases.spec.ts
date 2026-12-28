/**
 * [INPUT]: 本地 fixture Web 的 GitHub 风格短 URL。
 * [OUTPUT]: 个人、组织、仓库及仓库深层别名的 canonical 跳转和保留路径回归。
 * [POS]: 兼容路由浏览器验收，不替代真实远端账号与权限测试。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

test("single-segment aliases resolve users and organizations", async ({ page }) => {
  await page.goto("/alice");
  await expect(page).toHaveURL("/users/alice");
  await expect(page.getByRole("heading", { name: "Alice Chen", exact: true })).toBeVisible();

  await page.goto("/infra");
  await expect(page).toHaveURL("/orgs/infra");
  await expect(page.getByRole("heading", { name: "infra", exact: true })).toBeVisible();
});

test("repository aliases preserve supported deep paths and query parameters", async ({ page }) => {
  await page.goto("/alice/demo");
  await expect(page).toHaveURL("/repos/alice/demo");
  await expect(page.getByRole("heading", { name: "OpenGit demo", exact: true })).toBeVisible();

  await page.goto("/alice/demo/issues?state=closed");
  await expect(page).toHaveURL("/repos/alice/demo/issues?state=closed");
  await expect(page.getByRole("heading", { name: "Issues", exact: true })).toBeVisible();

  await page.goto("/alice/demo/releases/v1.7.2");
  await expect(page).toHaveURL("/repos/alice/demo/releases/djEuNy4y");
  await expect(page.getByRole("heading", { name: "Resource explorer", exact: true })).toBeVisible();

  await page.goto("/alice/demo/releases/v1/feature");
  await expect(page).toHaveURL("/repos/alice/demo/releases/djEvZmVhdHVyZQ");
});

test("explicit system routes keep their canonical paths", async ({ page }) => {
  await page.goto("/search");
  await expect(page).toHaveURL("/search");
  await expect(page.getByRole("heading", { name: "Search OpenGit", exact: true })).toBeVisible();
});

test("unknown aliases return 404", async ({ page }) => {
  expect((await page.goto("/missing-alias"))?.status()).toBe(404);
  expect((await page.goto("/alice/missing-repository"))?.status()).toBe(404);
  expect((await page.goto("/alice/demo/unknown-section"))?.status()).toBe(404);
});
