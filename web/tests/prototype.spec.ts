/**
 * [INPUT]: 含系统配置与邮箱分区、单栏全宽收件箱与组织设置三页的本地 Web 原型和 Chromium 桌面、手机视口。
 * [OUTPUT]: 固定双栏主页、贡献图八档绿色、零值与提交提示、活动详情、个人设置共享顶栏、品牌首页导航、页脚署名与项目链接、浏览器图标尺寸和透明圆角、仓库短路由与标题、成员搜索到资料页和搜索切换、排序与个人星标、顶部通知铃铛和仓库名称、克隆菜单、仓库设置等应用页面统一内容宽度、演示交互、响应式和数据隔离回归断言。
 * [POS]: 静态原型验收，不覆盖真实服务端鉴权、写入或 SSE。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";

const repo = "/alice/demo";

test("the OpenGit logo links home and matches the tab icon", async ({ page }) => {
  const mark = "/brand/opengit-logo.svg";
  const home = page.getByRole("link", { name: "OpenGit home", exact: true });
  await page.goto("/login");
  await expect(page.locator('link[rel="icon"][sizes="any"]')).toHaveAttribute("href", mark);
  for (const size of [64, 128]) {
    const icon = page.locator(`link[rel="icon"][type="image/png"][sizes="${size}x${size}"]`);
    await expect(icon).toHaveAttribute("href", `/brand/opengit-logo-${size}.png`);
    const pixels = await icon.evaluate(async (link: HTMLLinkElement) => {
      const image = new Image();
      image.src = link.href;
      await image.decode();
      const { naturalWidth: width, naturalHeight: height } = image;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const alpha = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[3];
      return {
        width, height,
        corners: [alpha(0, 0), alpha(width - 1, 0), alpha(0, height - 1), alpha(width - 1, height - 1)],
        top: alpha(width / 2, 0),
      };
    });
    expect(pixels).toEqual({ width: size, height: size, corners: [0, 0, 0, 0], top: 255 });
  }
  await expect(home).toHaveAttribute("href", "/");
  await expect(home).toHaveClass(/login-brand-region/);
  await expect(home).toContainText(">_");
  await expect(home).toContainText("OpenGit");
  await expect(home).not.toContainText(["work", "space"].join(""));
  await home.click();
  await expect(page).toHaveURL("/");
  await expect(page).toHaveTitle("Home · OpenGit");
  const logo = page.getByRole("link", { name: "OpenGit home", exact: true }).locator("img");
  await expect(logo).toHaveAttribute("src", mark);
  await logo.evaluate((image: HTMLImageElement) => image.decode());
  await expect(page.getByRole("search")).toBeVisible();
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute("src", mark);
  const footer = page.getByRole("contentinfo");
  await expect(footer.locator("img")).toHaveAttribute("src", mark);
  await expect(footer.getByRole("link", { name: "Developed by @zhubby" })).toHaveAttribute("href", "https://github.com/zhubby");
  await expect(footer.getByRole("link", { name: "GitHub", exact: true })).toHaveAttribute("href", "https://github.com/zhubby/OpenGit");
  await expect(footer.locator('a[href="/login"]')).toHaveCount(0);
});

test("login is a read-only preview and activation returns to it", async ({ page }) => {
  await page.goto("/login");
  const tabs = page.getByRole("tablist", { name: "Login methods" }).getByRole("tab");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "false");
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  const token = page.getByLabel("Sample personal token");
  await expect(token).not.toBeEditable();
  await expect(token).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(token).toHaveAttribute("type", "text");
  await page.getByRole("link", { name: /Invitation and CLI access/ }).click();
  await expect(page.getByText(/og auth accept-invite bob/)).toBeVisible();
  await page.getByRole("link", { name: /Back to login/ }).click();
  await page.getByRole("link", { name: /Open demo home/ }).click();
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
});

test("login showcase cycles highlighted code without affecting authentication", async ({ page }) => {
  await page.goto("/login");
  const showcase = page.getByTestId("login-code-showcase");
  await expect(showcase).toBeVisible();
  await expect(showcase.getByText("TypeScript", { exact: true })).toBeVisible();
  await expect(showcase.locator(".code-token-keyword").first()).toBeVisible();
  expect(await showcase.locator(".code-token-keyword").count()).toBeGreaterThan(0);
  expect(await showcase.locator(".code-token-string").count()).toBeGreaterThan(0);
  await expect(showcase).not.toContainText("Control plane connected");
  await expect(showcase).toContainText("const session");
  await page.waitForTimeout(3700);
  await expect(showcase.getByText("Rust", { exact: true })).toBeVisible();
  await expect(showcase).toContainText("OpenGit::connect");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "Open a session", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector("main")!).getPropertyValue("scrollbar-width"))).toBe("none");
});

test("issue search keeps # numbers separate from ! merge requests", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Personal activity" })).toBeVisible();
  const mergeRequests = page.getByRole("region", { name: "Open merge requests" });
  await expect(mergeRequests).toContainText("Fix event replay");
  await expect(mergeRequests.locator('a[href="/alice/demo/pulls/43"]')).toContainText("Fix event replay");
  const search = page.getByRole("textbox", { name: "Search OpenGit" });
  await expect(search).toHaveCount(1);
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await search.fill("#43");
  await expect(page.getByText("No results found.")).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("terminal");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=terminal$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Search OpenGit");
  await expect(page.getByRole("region", { name: "Global search results" })).toContainText("alice/terminal-ui");
  await page.goto("/search?q=infra");
  await expect(page.getByRole("region", { name: "Global search results" }).locator('a[href="/infra"]')).toBeVisible();
  await page.goto("/search?q=alice");
  await expect(page.getByRole("region", { name: "Global search results" }).locator('a[href="/alice"]')).toBeVisible();
});

test("the header search replaces Explore with browse, direct fuzzy search, and resource links", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Explore", exact: true })).toHaveCount(0);
  const search = page.getByRole("textbox", { name: "Search OpenGit" });
  const commandBar = page.locator(".command-bar");
  const before = await commandBar.boundingBox();
  const bell = await page.getByRole("button", { name: /notifications/i }).boundingBox();
  expect(bell).not.toBeNull();
  if (page.viewportSize()!.width > 760) expect(bell!.x - (before!.x + before!.width)).toBeCloseTo(8);
  await search.focus();
  await expect(page.getByText("Browse repositories and resources")).toBeVisible();
  const after = await commandBar.boundingBox();
  expect(after!.width).toBeGreaterThan(before!.width);
  const frame = (await page.locator(".global-top-bar__inner").boundingBox())!;
  if (page.viewportSize()!.width > 760) {
    const brand = (await page.locator(".global-brand").boundingBox())!;
    expect(after!.x).toBeLessThanOrEqual(brand.x + brand.width);
    expect(after!.width).toBeGreaterThan(before!.width);
  } else {
    expect(after!.width).toBeCloseTo(frame.width);
  }
  await search.press("Escape");
  await expect(commandBar).toHaveAttribute("data-expanded", "false");
  await search.click();
  await commandBar.locator('a[href="/explore"]').click();
  await expect(page).toHaveURL("/explore");
  await page.goto("/");
  await search.press("Enter");
  await expect(page).toHaveURL("/search");
  await search.fill("terminal");
  const repository = page.getByRole("link", { name: /alice\/terminal-ui/ }).first();
  await expect(repository).toBeVisible();
  await repository.click();
  await expect(page).toHaveURL("/alice/terminal-ui");

  await page.goto("/");
  await search.fill("typescript");
  await search.press("Enter");
  await expect(page).toHaveURL("/search?q=typescript");
  await expect(page.getByRole("region", { name: "Global search results" })).toContainText("alice/terminal-ui");
});

test("header member search links open fixture public profiles", async ({ page }) => {
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search OpenGit" });
  await search.fill("jules");
  const member = page.getByRole("link", { name: /Jules Martin \(@jules\)/ }).first();
  await expect(member).toHaveAttribute("href", "/jules");
  await member.click();
  await expect(page).toHaveURL("/jules");
  await expect(page.getByRole("heading", { name: "Jules Martin", exact: true })).toBeVisible();
});

test("the global top bar keeps a compact fixed height across app and account pages", async ({ page }) => {
  const expectedHeight = page.viewportSize()!.width <= 760 ? 52 : 56;
  for (const path of ["/", "/account/preferences", "/account/interface", "/account/notifications"]) {
    await page.goto(path);
    const header = page.getByRole("banner");
    await expect(header).toBeVisible();
    await expect(header.getByRole("search")).toBeVisible();
    await expect(header.getByRole("button", { name: /Notifications/ })).toBeVisible();
    await expect(header.getByLabel("Create new", { exact: true })).toBeVisible();
    await expect(header.getByLabel("alice account", { exact: true })).toBeVisible();
    await expect(header.getByRole("link", { name: "Back to home" })).toHaveCount(0);
    const box = await header.boundingBox();
    expect(box?.height, path).toBe(expectedHeight);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    const brand = header.getByRole("link", { name: "OpenGit home", exact: true });
    const brandBox = await brand.boundingBox();
    expect(brandBox?.y, path).toBeGreaterThanOrEqual(0);
    expect(brandBox!.y + brandBox!.height, path).toBeLessThanOrEqual(expectedHeight);
    if (page.viewportSize()!.width <= 760) {
      await expect(brand.locator("span")).toHaveCSS("font-size", "0px");
      await expect(brand.locator("img")).toHaveCSS("width", "26px");
    }
  }
});

test("code search filters visible source and links to the matching line", async ({ page }) => {
  await page.goto("/search?q=stream&kind=code");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Search OpenGit");
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results).toContainText("alice/demo/crates/core/src/activity.rs");
  await expect(results.locator("mark")).toHaveCount(3);
  await expect(results.locator('a[href*="/alice/demo/tree/crates/core/src/activity.rs"]').first()).toHaveAttribute("href", /#L[1-9]/);
  await page.getByText("Filters", { exact: true }).click();
  await page.getByLabel("Repository", { exact: true }).selectOption("alice/demo");
  await page.getByLabel("Path prefix", { exact: true }).fill("docs");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No matching resources were found.")).toBeVisible();
});

test("repository directory filters and sorts with keyboard and pointer input", async ({ page, hasTouch }) => {
  await page.goto("/explore");
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "Starred", exact: true })).toHaveCount(0);
  await expect(main.locator('a[href="/new/import"], select')).toHaveCount(0);
  const results = page.getByRole("region", { name: "Repository results" });
  const rows = results.getByRole("link");
  const sort = main.getByRole("combobox", { name: "Sort repositories" });
  await expect(sort).toHaveText("Recently updated");
  await sort.press("Space");
  await expect(sort).toHaveAttribute("aria-expanded", "true");
  await sort.press("End");
  await sort.press("Escape");
  await expect(sort).toHaveAttribute("aria-expanded", "false");
  await expect(sort).toBeFocused();
  await expect(sort).toHaveText("Recently updated");
  if (hasTouch) await sort.tap();
  else await sort.click();
  const mostStars = main.getByRole("option", { name: "Most stars" });
  await expect(mostStars).toBeInViewport({ ratio: 1 });
  if (hasTouch) await mostStars.tap();
  else await mostStars.click();
  await expect(sort).toHaveText("Most stars");
  await expect(rows.first()).toContainText("opengit-docs");
  await sort.press("Enter");
  await expect(mostStars).toHaveAttribute("aria-selected", "true");
  await sort.press("Home");
  await sort.press("ArrowDown");
  await sort.press("Enter");
  await expect(sort).toHaveText("Name A–Z");
  await expect(rows.nth(1)).toContainText("opengit-docs");
  const filter = page.getByLabel("Filter repositories", { exact: true });
  await filter.fill("unknown");
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: "Reset filters" }).click();
  await filter.fill("typescript");
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(page.getByRole("region", { name: "Source preview" })).toContainText("terminal.tsx");
  await expect(page.getByText("refs/heads/trunk")).toBeVisible();
  await expect(page.getByRole("link", { name: /Issues\s*0/ })).toBeVisible();
});

test("Stars in the account menu only lists repositories the user has starred", async ({ page }) => {
  await page.goto("/alice/terminal-ui");
  const openStars = async () => {
    await page.getByLabel("alice account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Stars", exact: true }).click();
    await expect(page).toHaveURL("/stars");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Stars");
  };
  const starButton = page.getByRole("button", { name: "Star", exact: true });
  await expect(starButton).toContainText("8");
  await starButton.click();
  const starredButton = page.getByRole("button", { name: "Starred", exact: true });
  await expect(starredButton).toHaveAttribute("aria-pressed", "true");
  await expect(starredButton).toContainText("9");
  await openStars();
  const rows = page.getByRole("link", { name: /^Open repository / });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("terminal-ui");
  await expect(rows.first()).toContainText("9");
  await page.getByLabel("Filter repositories", { exact: true }).fill("demo");
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(page).toHaveURL("/alice/terminal-ui");
  await starredButton.click();
  await expect(starButton).toHaveAttribute("aria-pressed", "false");
  await expect(starButton).toContainText("8");
  await openStars();
  await expect(page.getByText("You haven’t starred any repositories yet.")).toBeVisible();
  await expect(rows).toHaveCount(0);
});

test("issue counts, state filter, wrapping and closed detail", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Open issues" }).locator('a[href^="/alice/demo/issues/"]')).toHaveCount(3);
  await page.getByRole("link", { name: "Open repository alice/demo" }).click();
  await page.getByRole("link", { name: /Issues\s*3/ }).click();
  const panel = page.getByRole("region", { name: "Repository issues" });
  const rows = panel.getByRole("link");
  await expect(rows).toHaveCount(3);
  const title = panel.getByText(/Add a compact tree view/);
  await expect(title).toBeVisible();
  expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.getByRole("button", { name: "All 4" }).click();
  await expect(rows).toHaveCount(4);
  await panel.getByRole("button", { name: "Closed 1" }).click();
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(page).toHaveURL(repo + "/issues/37");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Document private CA rotation");
  await expect(page.getByRole("button", { name: "Reopen issue" })).toBeDisabled();
});

for (const locale of ["en", "zh-CN"]) test.describe(`home contribution grid in ${locale}`, () => {
  test.use({ locale });
  test("shows eight green shades, separate empty cells and exact commit counts", async ({ page, hasTouch }) => {
    const chinese = locale === "zh-CN";
    await page.goto("/");
    const panel = page.getByRole("region", { name: chinese ? "个人活动统计" : "Personal activity" });
    await expect(panel).toContainText(chinese ? "最近 182 天" : "Last 182 days");
    await expect(panel).not.toContainText(/默认分支语言分布|Languages on default branches|TypeScript|Rust|CSS/);
    const grid = panel.getByRole("group", { name: chinese ? /贡献网格/ : /Contribution grid/ });
    const cells = grid.getByRole("button");
    await expect(cells).toHaveCount(182);
    const days = await cells.evaluateAll(items => items.map(el => ({
      count: parseInt(el.getAttribute("aria-label")!, 10),
      color: getComputedStyle(el).backgroundColor,
    })));
    const total = days.reduce((sum, day) => sum + day.count, 0);
    await expect(panel).toContainText(chinese ? `共 ${total} 次贡献` : `${total} total contributions`);
    const empty = new Set(days.filter(day => day.count === 0).map(day => day.color));
    const active = days.filter(day => day.count > 0).sort((a, b) => a.count - b.count);
    const colors = [...new Set(active.map(day => day.color))];
    expect(empty.size).toBe(1);
    expect(colors).toHaveLength(8);
    expect(colors.every(color => !empty.has(color))).toBe(true);
    const legend = panel.locator("span[aria-hidden]").filter({ hasText: chinese ? "少" : "Less" });
    const swatches = await legend.locator("span").evaluateAll(items => items.map(el => getComputedStyle(el).backgroundColor));
    expect(swatches).toEqual([...empty, ...colors]);

    const tip = panel.getByRole("tooltip");
    await grid.scrollIntoViewIfNeeded();
    for (const [index, count] of [[0, 0], [181, 8], [180, 1]]) {
      const cell = cells.nth(index);
      if (hasTouch) await cell.tap();
      else await cell.hover();
      await expect(tip).toContainText(chinese ? `${count} 次提交` : `${count} commit${count === 1 ? "" : "s"}`);
      await expect(tip).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} – \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
      expect(await tip.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
      })).toBe(true);
    }
    if (hasTouch) await panel.getByRole("heading").tap();
    else await page.mouse.move(1, 1);
    await expect(tip).toBeHidden();
    await cells.first().focus();
    await page.keyboard.press("End");
    await expect(cells.last()).toBeFocused();
    await expect(tip).toContainText(chinese ? "8 次提交" : "8 commits");
    await page.keyboard.press("ArrowUp");
    await expect(tip).toContainText(chinese ? "1 次提交" : "1 commit");
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

test("home uses two independent columns and a fixed reading order on small screens", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const sections = page.getByRole("main").locator("section[aria-label]");
  const layout = await sections.evaluateAll(elements => elements.map(element => {
    const { x, y, width, bottom } = element.getBoundingClientRect();
    return { name: element.getAttribute("aria-label"), x, y, width, bottom };
  }));
  expect(layout.map(row => row.name)).toEqual(["Home summary", "Pending items", "Recent activity", "Open issues", "Open merge requests", "Recent repositories", "My organizations", "Personal activity"]);
  const [, pending, activity, , requests, repos, organizations, stats] = layout;
  if (page.viewportSize()!.width >= 960) {
    expect(repos.x).toBeGreaterThan(pending.x + pending.width);
    expect(repos.y).toBe(pending.y);
    expect(activity.y).toBeLessThan(repos.bottom);
    expect(organizations.y).toBeGreaterThanOrEqual(repos.bottom);
    expect(stats.y).toBeGreaterThanOrEqual(organizations.bottom);
    await page.setViewportSize({ width: 960, height: 900 });
    const statistics = page.getByRole("region", { name: "Personal activity" });
    const label = statistics.getByText("Repositories", { exact: true });
    await expect(label).toBeVisible();
    expect(await label.evaluate(element => element.clientHeight <= parseFloat(getComputedStyle(element).lineHeight))).toBe(true);
    expect((await statistics.boundingBox())!.x).toBeGreaterThan((await sections.nth(1).boundingBox())!.x);
    await page.setViewportSize({ width: 959, height: 900 });
    expect((await statistics.boundingBox())!.x).toBe((await sections.nth(1).boundingBox())!.x);
  } else {
    expect(repos.x).toBe(pending.x);
    expect(repos.y).toBeGreaterThan(requests.bottom);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("region", { name: "Pending items" }).locator("[data-notification-id]")).toHaveCount(2);
});

test("home activity links the latest five summaries to their resources", async ({ page }) => {
  await page.goto("/");
  const feed = page.getByRole("region", { name: "Recent activity" });
  const rows = feed.getByRole("listitem");
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText("!43");
  await expect(rows.first()).toContainText("fix/stream-retry → main");
  await expect(rows.first().getByRole("link")).toHaveAttribute("href", repo + "/pulls/43");
  await expect(rows.nth(1)).toContainText("SSE reconnect loses the last event");
  await expect(rows.nth(3)).toContainText("SHA-256 checksum");
  await expect(rows.nth(3).getByRole("link")).toHaveAttribute("href", repo + "/issues/39");
  await expect(rows.nth(4)).toContainText("fix/stream-retry");
  await expect(feed).not.toContainText("Resource explorer");
  await rows.nth(2).getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Filter events by cursor");
});

test("interface retains automatic language selection without home section controls", async ({ page }) => {
  await page.goto("/account/interface");
  await expect(page.getByRole("combobox", { name: "Language" })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Home layout" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Move section|Save layout/ })).toHaveCount(0);
});

test("application pages share the frame width", async ({ page }) => {
  const routes = [
    "/", "/explore", "/stars", "/search", "/notifications", "/organizations", "/organizations/new",
    "/infra", "/infra?tab=members", "/infra?tab=settings", "/infra?tab=notifications",
    "/alice/demo", "/alice/demo/commits",
    "/alice/demo/commit/9f3a1c2111111111111111111111111111111111",
    "/alice/demo/tree/crates/core/src/activity.rs", "/alice/demo/issues",
    "/alice/demo/issues/42", "/alice/demo/pulls", "/alice/demo/pulls/43",
    "/alice/demo/releases", "/alice/demo/releases/v1.7.2", "/alice/demo/settings?tab=access",
    "/account/preferences", "/account/interface", "/account/notifications", "/account/audit",
    "/alice", "/admin/health", "/admin/settings", "/admin/settings?section=mail",
  ];
  for (const route of routes) {
    await page.goto(route);
    const frame = page.locator("main.frame");
    await expect(frame).toBeVisible();
    const widths = await frame.evaluate((element) => {
      const width = element.getBoundingClientRect().width;
      const children = [...element.children].map(child => child.getBoundingClientRect().width);
      return { width, children, documentWidth: document.documentElement.scrollWidth };
    });
    expect(Math.max(...widths.children), route).toBeGreaterThanOrEqual(widths.width - 2);
    expect(widths.documentWidth).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
});

test("repository overview replaces activity and copy controls with repository information", async ({ page }) => {
  await page.goto(repo);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("alice/demo");
  await expect(page.getByRole("link", { name: /All repositories/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy link", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Repository activity" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText("About");
  await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText("Releases");
  await expect(page.getByRole("status", { name: "Repository live status" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "OpenGit demo", level: 2 })).toBeVisible();
});

test("watch preference is local to a repository and resets on reload", async ({ page }) => {
  await page.goto(repo);
  const watch = page.getByRole("button", { name: "Watch", exact: true });
  const watching = page.getByRole("button", { name: "Watching", exact: true });
  await watch.click();
  await expect(watching).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("link", { name: "Code", exact: true }).click();
  await expect(page.getByRole("region", { name: "Directory contents" })).toBeVisible();
  await expect(watching).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("link", { name: /All repositories/ })).toHaveCount(0);
  const search = page.getByRole("search");
  await search.getByRole("textbox").fill("terminal-ui");
  await search.locator('a[href="/alice/terminal-ui"]').click();
  await expect(page).toHaveURL("/alice/terminal-ui");
  await expect(watch).toHaveAttribute("aria-pressed", "false");
  await watch.click();
  await expect(watching).toBeVisible();
  await page.goto("/alice/terminal-ui");
  await expect(watch).toHaveAttribute("aria-pressed", "false");
});

test("code navigation preserves path and changes content with revision", async ({ page }) => {
  await page.goto(repo);
  await expect(page.getByRole("link", { name: "Browse code" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "README.md", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Code", exact: true }).click();
  for (const entry of ["crates", "core", "src", "activity.rs"]) {
    await page.getByRole("region", { name: "Directory contents" }).getByRole("link").filter({ hasText: entry }).click();
  }
  const source = page.getByRole("region", { name: "Source preview" });
  await expect(source).toContainText("9f3a1c2");
  await expect(source).toContainText("last_id: u64");
  const branchSelector = page.getByRole("navigation", { name: "Repository ref" });
  const branchTrigger = branchSelector.getByRole("button", { name: "Select branch" });
  await expect(branchTrigger).toBeVisible();
  await expect(branchTrigger).toHaveAttribute("aria-expanded", "false");
  await expect(branchSelector.getByRole("menu", { name: "Branches" })).toHaveCount(0);
  await branchTrigger.click();
  await expect(branchTrigger).toHaveAttribute("aria-expanded", "true");
  await expect(branchSelector.getByRole("menu", { name: "Branches" })).toBeVisible();
  await expect(branchSelector.getByRole("menuitem", { name: "main", exact: true })).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");
  await expect(branchTrigger).toHaveAttribute("aria-expanded", "false");
  await expect(branchTrigger).toBeFocused();
  await branchTrigger.click();
  await page.getByRole("region", { name: "Source of crates/core/src/activity.rs" }).click({ position: { x: 2, y: 2 } });
  await expect(branchTrigger).toHaveAttribute("aria-expanded", "false");
  await branchTrigger.press("ArrowDown");
  await expect(branchSelector.getByRole("menuitem", { name: "main", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(branchSelector.getByRole("menuitem", { name: "fix/stream-retry", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(branchTrigger).toBeFocused();
  await branchTrigger.click();
  await branchSelector.getByRole("menuitem", { name: "fix/stream-retry" }).click();
  await expect(branchTrigger).toHaveAttribute("aria-expanded", "false");
  await expect(page).toHaveURL(repo + "/tree/crates/core/src/activity.rs?ref=fix%2Fstream-retry");
  await expect(source).toContainText("e82a45f");
  await expect(source).toContainText("cursor.confirmed_id");
  await page.getByRole("link", { name: "core", exact: true }).click();
  await expect(page).toHaveURL(repo + "/tree/crates/core?ref=fix%2Fstream-retry");
  await page.getByRole("button", { name: "Clone", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download archive" })).toBeDisabled();
});

test("top-right notification bell opens the inbox and tracks unread state", async ({ page }) => {
  await page.goto("/");
  const summary = page.getByRole("region", { name: "Home summary" });
  const header = page.getByRole("banner");
  const bell = header.getByRole("button", { name: /^Notifications(?: \(\d+\))?$/ });
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: /Notifications/ })).toHaveCount(0);
  await expect(bell).toHaveAccessibleName("Notifications (2)");
  await expect(bell).toHaveAttribute("title", "2 unread notifications");
  await expect(bell.locator("svg")).toBeVisible();
  const brandBounds = await header.getByRole("link", { name: "OpenGit home" }).boundingBox();
  const bellBounds = await bell.boundingBox();
  const accountBounds = await header.getByLabel("alice account").boundingBox();
  expect(brandBounds && bellBounds && accountBounds).toBeTruthy();
  expect(bellBounds!.width).toBeGreaterThanOrEqual(44);
  expect(bellBounds!.height).toBeGreaterThanOrEqual(44);
  expect(bellBounds!.x).toBeGreaterThan(brandBounds!.x + brandBounds!.width);
  expect(bellBounds!.x + bellBounds!.width).toBeLessThanOrEqual(accountBounds!.x);
  expect(Math.abs(bellBounds!.y + bellBounds!.height / 2 - brandBounds!.y - brandBounds!.height / 2)).toBeLessThan(3);
  await expect(summary).toContainText("2 unread");
  await page.getByRole("button", { name: /Mark as read: jules/ }).click();
  await expect(summary).toContainText("1 unread");
  await expect(bell).toHaveAccessibleName("Notifications (1)");
  await bell.click();
  await page.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: "View inbox" }).click();
  await expect(page).toHaveURL("/notifications");
  await expect(bell).toHaveAttribute("aria-current", "page");
  const inbox = page.getByRole("region", { name: "Inbox" });
  const frame = page.locator("main.frame");
  await expect(frame.getByRole("complementary")).toHaveCount(0);
  await expect(inbox).toBeVisible();
  const bounds = await frame.boundingBox();
  const listBounds = await inbox.boundingBox();
  expect(listBounds!.x).toBeCloseTo(bounds!.x);
  expect(listBounds!.width).toBeCloseTo(bounds!.width);
  await inbox.getByRole("button", { name: "Unread" }).click();
  await expect(inbox.getByRole("button", { name: /^Mark as read:/ })).toHaveAttribute("title", "Mark as read");
  await expect(inbox.getByRole("link")).toHaveCount(1);
  await expect(inbox.getByRole("link")).toContainText("alice/demo");
  await inbox.getByRole("link", { name: /mika opened Issue #42/ }).click();
  await expect(page).toHaveURL(repo + "/issues/42");
  await page.getByRole("link", { name: "OpenGit home", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(summary).toContainText("0 unread");
  await expect(bell).toHaveAccessibleName("Notifications");
  await expect(bell).not.toHaveAttribute("aria-current");
  await expect(bell.locator("span")).toHaveCount(0);
  await expect(page.getByText("All caught up.")).toBeVisible();
});

test("account menu places Admin behind the administrator boundary and settings expose audit", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("alice account", { exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Personal settings", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Admin", exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Admin", exact: true }).click();
  await expect(page).toHaveURL("/admin/health");
  await page.goto("/account/audit");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Audit");
});

test("invalid and cross-repository resources return HTTP 404", async ({ request }) => {
  for (const path of ["/ghost/missing", "/alice/terminal-ui/issues/42",
    ...["/issues/999", "/issues/43", "/issues/042", "/issues/4.2e1", "/tree/no/such/path",
      "/tree?ref=missing", "/tree?ref=", "/tree?ref=main&ref=main"].map(s => repo + s)]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});

test("routes fit the viewport and render with reduced motion", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  for (const path of ["/", "/login", "/activate", "/notifications", "/explore", "/stars", repo, repo + "/issues",
    repo + "/issues/42", repo + "/tree/crates/core/src/activity.rs", "/infra/opengit-docs"]) {
    expect((await page.goto(path))?.status(), path).toBe(200);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { message: path }).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("main")!).animationName)).toBe("none");
  }
  await expect(page.getByRole("region", { name: "Source preview" })).toContainText("operations.md");
  expect(errors).toEqual([]);
});
