/**
 * [INPUT]: 生产构建的演示页面、OpenGit 搜索和可控延迟的导航请求。
 * [OUTPUT]: 顶部光带的进度、结束、连续跳转和减少动态效果回归。
 * [POS]: Web 导航反馈验收，覆盖客户端和整页跳转。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";

test.skip(!!process.env.OPENGIT_TEST_URL, "Uses fixture routes");

async function hold(page: Page, matches: (url: URL) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(matches, async route => {
    await gate;
    await route.continue();
  });
  return release;
}

async function expectIdle(page: Page) {
  const bar = page.locator(".navigation-progress");
  await expect(bar).toHaveAttribute("data-phase", "idle");
  await expect(bar).toHaveCSS("opacity", "0");
  await expect(page.getByRole("progressbar", { name: "Loading…" })).toHaveCount(0);
}

async function openNotifications(page: Page, noWaitAfter = false) {
  await page.getByRole("button", { name: /^Notifications(?: \(\d+\))?$/ }).click();
  await page.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: "View inbox" }).click({ noWaitAfter });
}

test("the top light advances during a slow link and fades after navigation", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const release = await hold(page, url => url.pathname === "/notifications");
  await page.goto("/");
  await expectIdle(page);
  const bar = page.getByRole("progressbar", { name: "Loading…" });
  try {
    await openNotifications(page, true);
    await expect(bar).toHaveCSS("opacity", "1");
    await expect(bar).toHaveCSS("pointer-events", "none");
    const start = await bar.boundingBox();
    expect(start).toMatchObject({ y: 0, height: 3, width: page.viewportSize()!.width });
    const right = () => bar.evaluate(el => el.getBoundingClientRect().right);
    await expect.poll(right).toBeGreaterThan(start!.x + start!.width + 5);
    expect(await right()).toBeLessThan(start!.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(start!.width);
    await page.screenshot({ path: info.outputPath("navigation.png"), clip: { x: 0, y: 0, width: start!.width, height: 130 } });
  } finally {
    release();
  }
  await expect(page).toHaveURL("/notifications");
  await expectIdle(page);
});

test("a second navigation keeps the light on when the older route returns", async ({ page }) => {
  const releaseSearch = await hold(page, url => url.pathname === "/notifications");
  const releaseInbox = await hold(page, url => url.pathname === "/stars");
  await page.goto("/");
  const bar = page.getByRole("progressbar", { name: "Loading…" });
  try {
    await openNotifications(page, true);
    await expect(bar).toBeVisible();
    await page.getByLabel("alice account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Stars", exact: true }).click({ noWaitAfter: true });
    await expect(bar).toBeVisible();
    releaseSearch();
    releaseInbox();
    await expect(page).toHaveURL("/stars");
  } finally {
    releaseSearch();
    releaseInbox();
  }
  await expect(page).toHaveURL("/stars");
  await expectIdle(page);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expectIdle(page);
});

test("a slow abandoned route cannot keep the next page loading", async ({ page }) => {
  const release = await hold(page, url => url.pathname === "/admin/health");
  await page.goto("/");
  try {
    await page.getByLabel("alice account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Admin", exact: true }).click({ noWaitAfter: true });
    await expect(page.getByRole("progressbar", { name: "Loading…" })).toBeVisible();
    await openNotifications(page);
    await expect(page).toHaveURL("/notifications");
    await expectIdle(page);
  } finally {
    release();
  }
});

test("branch changes use a static light with reduced motion and skip anchors", async ({ page }) => {
  const path = "/repos/alice/demo/tree/crates/core/src/activity.rs";
  const release = await hold(page, url => url.pathname === path && url.searchParams.get("ref") === "fix/stream-retry");
  await page.goto(path);
  try {
    await page.getByRole("button", { name: "Select branch" }).click();
    await page.getByRole("menuitem", { name: "fix/stream-retry" }).click({ noWaitAfter: true });
    const bar = page.getByRole("progressbar", { name: "Loading…" });
    await expect(bar).toHaveCSS("transform", "none");
    await expect(bar).toHaveCSS("opacity", "1");
  } finally {
    release();
  }
  await expect(page).toHaveURL(path + "?ref=fix%2Fstream-retry");
  await expect(page.getByRole("region", { name: "Source preview" })).toContainText("cursor.confirmed_id");
  await expectIdle(page);
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await expect(page).toHaveURL(/#main-content$/);
  await expectIdle(page);
});

test("the Admin document link shows progress until the new page loads", async ({ page }) => {
  const release = await hold(page, url => url.pathname === "/admin/health");
  await page.goto("/");
  // 整页加载期间定位器会等新文档提交，先在旧文档内观察光条。
  const loading = page.waitForFunction(() => {
    const bar = document.querySelector('[role="progressbar"][aria-hidden="false"]');
    return bar && getComputedStyle(bar).opacity === "1";
  }, undefined, { timeout: 5000 });
  await page.getByLabel("alice account", { exact: true }).click();
  const click = page.getByRole("menuitem", { name: "Admin", exact: true }).click();
  try {
    await loading;
  } finally {
    release();
    await click;
  }
  await expect(page).toHaveURL("/admin/health");
  await expectIdle(page);
});
