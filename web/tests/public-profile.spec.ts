/**
 * [INPUT]: 本地 fixture Web、个人资料短路由和桌面/窄屏视口。
 * [OUTPUT]: 公开资料首屏、个人公开仓库、空列表和响应式边界回归。
 * [POS]: P2-1 浏览器层回归，不替代真实 TLS 账号和权限验收。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

for (const width of [1440, 390, 320]) {
  test(`public profile fits ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/alice");
    await expect(page.getByRole("heading", { name: "Alice Chen", exact: true })).toBeVisible();
    await expect(page.getByText("@alice", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pinned repositories", exact: true })).toHaveCount(0);
    const list = page.getByRole("region", { name: "Public repositories", exact: true });
    await expect(list.getByRole("heading", { name: "Public repositories" })).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(1);
    await expect(list.getByRole("link")).toHaveAttribute("href", "/alice/terminal-ui");
    await expect(list).toContainText("TypeScript");
    await expect(list).not.toContainText("alice/demo");
    await expect(list).not.toContainText("infra/opengit-docs");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await list.getByRole("link").click();
    await expect(page).toHaveURL("/alice/terminal-ui");
    await page.goto("/bob");
    await expect(list.getByRole("link")).toHaveCount(0);
    await expect(list.getByRole("status")).toHaveText("No public repositories yet.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("unknown fixture profiles return 404", async ({ page }) => {
  const response = await page.goto("/missing");
  expect(response?.status()).toBe(404);
});
