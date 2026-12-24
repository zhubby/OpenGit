/**
 * [INPUT]: 本地演示页面、触屏和桌面指针、运行时切换的系统动态效果偏好。
 * [OUTPUT]: 首页星光与卡片、登录面板和星标成功反馈的动画及静态回退检查。
 * [POS]: Web 动效浏览器回归，真实设置表单和远端星标写入另在仓库集成测试验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

test.skip(!!process.env.OPENGIT_TEST_URL, "Uses fixture routes");
test.use({ reducedMotion: "no-preference" });

test("stars sweep the ridge once and a pointer lights up only the hovered statistic", async ({ page, hasTouch }, info) => {
  await page.goto("/");
  const sky = page.locator(".home-banner > svg");
  await expect(sky).toHaveAttribute("aria-hidden", "true");
  await expect(sky).toHaveCSS("pointer-events", "none");
  const meteor = sky.locator("g").last();
  await expect(meteor).not.toHaveCSS("animation-name", "none");
  await expect(meteor).toHaveCSS("animation-iteration-count", "1");
  const stats = page.getByRole("region", { name: "Personal activity" });
  const first = stats.getByText("Repositories", { exact: true }).locator("..");
  const glow = () => first.evaluate(el => getComputedStyle(el, "::before").opacity);
  if (hasTouch) {
    await first.tap();
    expect(await first.evaluate(el => getComputedStyle(el, "::before").content)).toBe("none");
  } else {
    await first.hover({ position: { x: 32, y: 20 } });
    await expect.poll(async () => Number(await glow())).toBeGreaterThan(.1);
    const light = () => first.evaluate(el => getComputedStyle(el, "::before").backgroundImage);
    const initial = await light();
    await first.hover({ position: { x: 110, y: 20 } });
    await expect.poll(light).not.toEqual(initial);
    await page.screenshot({ path: info.outputPath("statistics.png") });
    await page.mouse.move(1, 1);
    await expect.poll(glow).toBe("0");
  }
  await expect.poll(() => sky.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(sky).toBeHidden();
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
  expect(await first.evaluate(el => getComputedStyle(el, "::before").content)).toBe("none");
});

test("switching login methods keeps the active form interactive and respects motion changes", async ({ page }) => {
  await page.goto("/login");
  const tabs = page.getByRole("tablist", { name: "Login methods" });
  const panel = page.getByRole("tabpanel");
  await tabs.getByRole("tab", { name: "Password login" }).click();
  await expect(panel).not.toHaveCSS("animation-name", "none");
  await expect(panel.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
  await tabs.getByRole("tab", { name: "Personal token login" }).click();
  await panel.getByRole("button", { name: "Show" }).click();
  await expect(panel.getByLabel("Sample personal token")).toHaveAttribute("type", "text");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tabs.getByRole("tab", { name: "Password login" }).click();
  await expect(panel).toHaveCSS("animation-name", "none");
  await tabs.getByRole("tab", { name: "Personal token login" }).click();
  await expect(panel.getByLabel("Sample personal token")).toHaveAttribute("type", "text");
  await expect(panel).toHaveCSS("transform", "none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("only adding a star sparks and changing motion preferences cancels an active burst", async ({ page }) => {
  await page.goto("/repos/alice/terminal-ui");
  const star = page.getByRole("button", { name: "Star", exact: true });
  const unstar = page.getByRole("button", { name: "Starred", exact: true });
  await expect(star).toContainText("8");
  const burst = page.locator("[data-click-spark]");
  await expect(burst).toHaveCount(0);
  await star.press("Enter");
  await expect(unstar).toHaveAttribute("aria-pressed", "true");
  await expect(burst).toHaveCSS("pointer-events", "none");
  await expect(burst).toHaveCount(0);
  await unstar.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(burst).toHaveCount(0);
  await star.click();
  await expect(burst).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(burst).toHaveCount(0);
  await unstar.click();
  await star.click();
  await expect(unstar).toHaveAttribute("aria-pressed", "true");
  await expect(burst).toHaveCount(0);
});
