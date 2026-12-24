/**
 * [INPUT]: 本地 fixture Web、公开资料路由和桌面/窄屏视口。
 * [OUTPUT]: 公开资料首屏、空置顶状态和响应式边界回归。
 * [POS]: P2-1 浏览器层回归，不替代真实 TLS 账号和权限验收。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

for (const width of [1440, 390, 320]) {
  test(`public profile fits ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/users/alice");
    await expect(page.getByRole("heading", { name: "Alice Chen", exact: true })).toBeVisible();
    await expect(page.getByText("@alice", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pinned repositories", exact: true })).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("No pinned repositories yet.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("unknown fixture profiles return 404", async ({ page }) => {
  const response = await page.goto("/users/missing");
  expect(response?.status()).toBe(404);
});
