/**
 * [INPUT]: 生产版演示仓库、桌面、平板与手机宽度的 Chromium。
 * [OUTPUT]: 共享短路由的组织仓库和个人公开仓库隔离、仓库导航顺序与窄屏分组、独立代码统计、完整 90 天趋势与 Git 标签、详情页权限入口、README 与侧栏宽度、许可证缺省、发布跳转、Markdown 语义和源码交互断言。
 * [POS]: 仓库概览、代码统计和代码树的浏览器回归，私有图片权限另由真实 TLS 套件验收。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { expect, test, type Locator } from "@playwright/test";
import { findTreeNode, getRepoTree } from "../lib/tree";

test("keeps related repository links together and opens read-only tags next to releases", async ({ page }, info) => {
  const requests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/repos/alice/demo/tags") requests.push(request.url());
  });
  await page.goto("/alice/demo/releases");
  const nav = page.getByRole("navigation", { name: "Repository navigation" });
  const links = nav.getByRole("link");
  expect(await links.evaluateAll(items => items.map(item => item.getAttribute("href")))).toEqual(
    ["", "/tree", "/issues", "/pulls", "/forum", "/wiki", "/releases", "/tags", "/stats", "/settings?tab=access"]
      .map(suffix => "/alice/demo" + suffix),
  );
  const tags = nav.getByRole("link", { name: "Tags", exact: true });
  const settings = nav.getByRole("link", { name: "Repository settings" });
  await expect(nav.locator('[aria-current="page"]')).toHaveText("Releases");
  await tags.click();
  await expect(page).toHaveURL("/alice/demo/tags");
  await expect(nav.locator('[aria-current="page"]')).toHaveText("Tags");
  const panel = page.getByRole("region", { name: "Repository tags" });
  await expect(panel.getByRole("article")).toContainText(["v1.7.2", "v1.6.1"]);
  await expect(panel.getByRole("button")).toHaveCount(0);
  const viewport = page.viewportSize()!;
  for (const width of info.project.name === "desktop" ? [768, 840, 896, viewport.width] : [viewport.width]) {
    await page.setViewportSize({ ...viewport, width });
    await page.evaluate(() => document.fonts.ready);
    const boxes = await links.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
    for (let i = 0; i < boxes.length; i += 2) {
      expect(boxes[i].y).toBe(boxes[i + 1].y);
      expect(boxes[i].right).toBeLessThan(boxes[i + 1].left);
    }
    if (width < 640) {
      const rows = boxes.map(box => box.y);
      expect([...new Set(rows)].map(y => rows.filter(row => row === y).length)).toEqual([4, 4, 2]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.screenshot({ path: info.outputPath("repository-tags.png"), fullPage: true });
  await settings.click();
  await expect(page).toHaveURL("/alice/demo/settings?tab=access");
  await expect(page.getByRole("tab")).toHaveText(["Access"]);
  await expect(panel).toHaveCount(0);
  expect(requests).toHaveLength(0);
  await page.goto("/alice/terminal-ui/tags");
  await expect(panel).toContainText("No tags have been created yet.");
});

test("code statistics load only on their own repository tab", async ({ page }, info) => {
  const base = "/alice/terminal-ui";
  const nav = page.getByRole("navigation", { name: "Repository navigation" });
  const overview = nav.getByRole("link", { name: "Overview" });
  const stats = nav.getByRole("link", { name: "Code statistics", exact: true });
  const panel = page.getByRole("region", { name: "Code statistics" });
  const requests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === base + "/stats") requests.push(request.url());
  });
  await page.goto(base);
  await expect(overview).toHaveAttribute("aria-current", "page");
  await expect(stats).toHaveAttribute("href", base + "/stats");
  await expect(page.getByRole("article")).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(requests).toHaveLength(0);

  await stats.click();
  await expect(page).toHaveURL(base + "/stats");
  await expect(nav.locator('[aria-current="page"]')).toHaveText("Code statistics");
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(panel).toContainText("trunk");
  await expect(panel).toContainText("TypeScript");
  await expect(panel.getByRole("heading", { name: "Commit changes" })).toBeVisible();
  const buckets = panel.getByRole("img", { name: /UTC/ });
  await expect(buckets).toHaveCount(13);
  await expect(buckets.first()).toHaveAccessibleName(/1 commit · \+128 \/ -0/);
  await expect(buckets.last()).toHaveAccessibleName(/0 commits · \+0 \/ -0/);
  await expect(panel.getByText("Commits in the last 90 days").locator("..")).toHaveText(/days1$/);
  expect((await buckets.first().locator("span").first().boundingBox())!.height).toBeGreaterThan(50);
  await expect(buckets.last().locator("span").first()).toHaveCSS("height", "0px");
  await page.reload();
  await expect(stats).toHaveAttribute("aria-current", "page");
  await expect(panel).toBeVisible();
  await page.screenshot({ path: info.outputPath("code-statistics.png"), fullPage: true });

  await overview.click();
  await expect(page).toHaveURL(base);
  await expect(page.getByRole("article")).toBeVisible();
  await expect(panel).toHaveCount(0);
});

test("repository heading links independently to the organization and the overview", async ({ page }) => {
  const base = "/infra/opengit-docs";
  await page.goto(base + "/tree");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("infra/opengit-docs");
  const owner = heading.getByRole("link", { name: "infra", exact: true });
  const repository = heading.getByRole("link", { name: "opengit-docs", exact: true });
  await expect(owner).toHaveAttribute("href", "/infra");
  await expect(repository).toHaveAttribute("href", base);
  await owner.focus();
  await page.keyboard.press("Tab");
  await expect(repository).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(base);
  await expect(page.getByRole("article")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await owner.click();
  await expect(page).toHaveURL("/infra");
  await expect(page.getByRole("region", { name: "Organization repositories" })).toContainText("infra/opengit-docs");
});

test("personal repository heading opens the personal detail page without organization controls", async ({ page }) => {
  await page.goto("/alice/demo");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("alice/demo");
  await heading.getByRole("link", { name: "alice", exact: true }).click();
  await expect(page).toHaveURL("/alice");
  await expect(page.getByRole("heading", { name: "Alice Chen", level: 1 })).toBeVisible();
  await expect(page.locator('main a[href="/alice?tab=members"], main a[href="/alice?tab=settings"]')).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Organization members" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Public repositories" })).toContainText("alice/terminal-ui");
  await expect(page.locator('main a[href="/alice/demo"]')).toHaveCount(0);
  await page.goto("/alice/demo");
  await expect(page).toHaveURL("/alice/demo");
  expect((await page.goto("/alice?tab=members"))?.status()).toBe(404);
  await expect(page).toHaveURL("/alice?tab=members");
  expect((await page.goto("/unknown-owner"))?.status()).toBe(404);
});

test("shows directory entries as name, latest commit and modified time columns", async ({ page }) => {
  await page.goto("/alice/demo/tree");
  const directory = page.getByRole("region", { name: "Directory contents" });
  if (page.viewportSize()!.width >= 640) {
    await expect(directory.getByText("Latest commit", { exact: true })).toBeVisible();
    await expect(directory.getByText("Last modified", { exact: true })).toBeVisible();
  }
  const row = directory.locator('[role="row"]').first();
  const cells = row.locator('[role="cell"]');
  await expect(cells).toHaveCount(3);
  await expect(cells.nth(0).getByRole("link")).toBeVisible();
  await expect(cells.nth(1)).toContainText("Initialize repository");
  const commitLink = cells.nth(1).getByRole("link");
  await expect(commitLink).toHaveAttribute("title", /Initialize repository\n.+ · [0-9a-f]{40}/);
  await expect(cells.nth(1).getByText(/ · [0-9a-f]{7}/)).toHaveCount(0);
  await expect(cells.nth(2)).toContainText(/ago/);
  if (page.viewportSize()!.width >= 640) {
    const boxes = await Promise.all([0, 1, 2].map(index => cells.nth(index).boundingBox()));
    expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x);
    expect(boxes[1]!.x).toBeLessThan(boxes[2]!.x);
  }
});

async function expectHighlighted(code: Locator) {
  await expect.poll(() => code.evaluate(element => {
    const colors = new Set([...element.querySelectorAll("span")]
      .filter(span => span.childElementCount === 0 && span.textContent?.trim())
      .map(span => getComputedStyle(span).color));
    return colors.size;
  })).toBeGreaterThan(1);
}

test("renders GFM, links to a heading and opens TSX on the default branch", async ({ page }, info) => {
  const base = "/alice/terminal-ui";
  await page.goto(base);
  const article = page.getByRole("article");
  await expect(page.getByRole("button", { name: "Copy link", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Repository activity" })).toHaveCount(0);
  const sidebar = page.getByRole("complementary", { name: "Repository information" });
  await expect(sidebar).toContainText("About");
  await expect(sidebar).toContainText("No file found");
  await expect(sidebar).toContainText("No releases yet.");
  await expect(sidebar).not.toContainText("MIT");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(article.getByRole("heading", { name: "terminal-ui", level: 2 })).toBeVisible();
  await expect(article.locator("strong")).toHaveText("React components");
  await expect(article.getByRole("table").locator("td code").last()).toHaveText('<main data-mode="pixel" />');
  const sample = article.locator("pre code");
  await expect(sample).toContainText("return <Terminal />;");
  await expectHighlighted(sample);
  await expect(article.locator('pre [id^="L"]')).toHaveCount(0);
  await expect(page.locator("#L2")).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  const body = (await article.boundingBox())!;
  const rail = (await sidebar.boundingBox())!;
  const nav = (await page.getByRole("navigation", { name: "Repository navigation" }).boundingBox())!;
  expect(body.x).toBeCloseTo(nav.x);
  expect(rail.x + rail.width).toBeCloseTo(nav.x + nav.width);
  if (page.viewportSize()!.width >= 1024) {
    expect(body.y).toBeCloseTo(rail.y);
    expect(body.width).toBeGreaterThan(nav.width * 0.7);
    expect(rail.width).toBeLessThanOrEqual(280);
  } else {
    expect(body.width).toBeCloseTo(nav.width);
    expect(rail.y).toBeGreaterThanOrEqual(body.y + body.height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach("readme", { body: await article.screenshot(), contentType: "image/png" });

  await article.getByRole("link", { name: "Usage" }).click();
  await expect(article.getByRole("heading", { name: "Usage" })).toHaveJSProperty("id", new URL(page.url()).hash.slice(1));
  await article.getByRole("link", { name: "Component source" }).click();
  await expect(page).toHaveURL(base + "/tree/src/components/terminal.tsx?ref=trunk");
  const code = page.locator("pre code");
  await expectHighlighted(code);
  await expect(code.locator("#L2")).toHaveText('return <main data-mode="pixel" />;');
  await expect(code.locator("main")).toHaveCount(0);
});

test("opens a recent release from the overview sidebar", async ({ page }) => {
  await page.goto("/alice/demo");
  const sidebar = page.getByRole("complementary", { name: "Repository information" });
  await expect(sidebar.getByRole("link", { name: "View all" })).toHaveAttribute("href", "/alice/demo/releases");
  await sidebar.getByRole("link", { name: /Resource explorer/ }).click();
  await expect(page).toHaveURL("/alice/demo/releases/v1.7.2");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Resource explorer");
});

test("follows a README line link and preserves the selectable source across branch changes", async ({ page }, info) => {
  await page.goto("/alice/demo");
  await page.getByRole("article").getByRole("link", { name: "Rust event stream" }).click();
  // 等浏览器完成行锚点定位，避免页面加载期间焦点移走，关闭刚打开的分支菜单。
  await page.waitForURL("/alice/demo/tree/crates/core/src/activity.rs?ref=main#L2", { waitUntil: "load" });
  const source = page.getByRole("region", { name: "Source preview" });
  const code = source.locator("pre code");
  await expect(code.locator("#L2")).toBeInViewport();
  const tree = getRepoTree("alice", "demo")!;
  for (const ref of ["main", "fix/stream-retry"]) {
    if (ref !== "main") {
      await page.getByRole("button", { name: "Select branch" }).click();
      await page.getByRole("menuitem", { name: ref, exact: true }).click();
    }
    const file = findTreeNode(tree.roots[ref], tree.previewPath);
    if (file?.kind !== "file") throw Error("Missing fixture");
    await expect(source).toContainText(file.oid);
    await expectHighlighted(code);
    await expect(code.locator('[id^="L"]')).toHaveCount(file.lines.length);
    const selected = await code.evaluate(element => {
      const selection = getSelection()!;
      selection.selectAllChildren(element);
      const value = selection.toString();
      selection.removeAllRanges();
      return value;
    });
    expect(selected).toBe(file.lines.join("\n"));
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await info.attach("source", { body: await source.screenshot(), contentType: "image/png" });
});
