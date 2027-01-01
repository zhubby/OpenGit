/**
 * [INPUT]: 生产 fixture Web、双语请求头、认证失败响应与当前全部页面路由，包含所有者短路由、Git 标签、独立组织通知页与组织和仓库设置。
 * [OUTPUT]: 运维、只读组织详情、仓库管理、账号邮箱、SMTP 弹窗、管理目录和各页面的首屏语言、metadata、主页活动动作、组织创建页标题、客户端一致性、讨论区和 Wiki 的双语标题、代码统计、提交及差异、星标空态、公开个人资料、随机头像、自定义语言下拉、自动保存与顶部通知、个人 SSH 密钥门禁、访问令牌弹窗、原文和三视口布局回归。
 * [POS]: 演示浏览器验收，覆盖管理导航和个人设置直达系统邮箱分区的链接，与真实账号偏好持久化测试独立。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { i18nRoutes, liveOnlyRoutes } from "./helpers/i18n-routes";

const fixture = !process.env.OPENGIT_TEST_URL;
function translated(locale: string, domain: string, key: string, values: Record<string, string> = {}) {
  const messages = JSON.parse(readFileSync(path.join(process.cwd(), "messages", locale, `${domain}.json`), "utf8")) as Record<string, string>;
  return messages[key].replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? `{${name}}`);
}
const routeHeadings: Record<string, [string, string]> = {
  "/": ["home", "welcome_back"], "/explore": ["repository", "repositories"], "/search": ["search", "page_title"],
  "/stars": ["common", "stars"], "/projects": ["directory", "projects_heading"],
  "/alice/demo/stats": ["repository", "code_statistics"],
  "/alice/demo/tags": ["repository", "tags_title"],
  "/alice/demo/forum": ["repository", "forum"], "/alice/demo/wiki": ["repository", "wiki"],
  "/admin/organizations": ["admin", "organizationsTitle"], "/admin/projects": ["admin", "projectsTitle"],
  "/admin/repositories": ["admin", "repositoriesTitle"],
  "/admin/users": ["admin", "usersTitle"], "/admin/operations": ["admin", "operations"],
  "/alice/demo/commits": ["history", "title"],
  "/alice/demo/issues": ["issues", "issues"], "/alice/demo/pulls": ["reviews", "merge_requests_label"],
  "/alice/demo/releases": ["releases", "releases"], "/alice/demo/settings?tab=access": ["repository", "settings"],
  "/notifications": ["notifications", "title"], "/organizations": ["directory", "organizations"], "/organizations/new": ["directory", "create_organization"],
  "/infra?tab=teams": ["directory", "teams"], "/infra?tab=members": ["directory", "members"], "/infra?tab=settings": ["directory", "settings"],
  "/infra?tab=notifications": ["directory", "organization_notifications"],
  "/admin/health": ["directory", "health"],
  "/admin/settings": ["admin", "settingsTitle"], "/admin/settings?section=mail": ["admin", "settingsTitle"],
  "/account/tokens": ["account", "tokensTitle"],
  "/account/audit": ["common", "audit"], "/login": ["auth", "openTitle"],
  "/register": ["auth", "createHeading"], "/activate": ["auth", "activateTitle"],
  "/account/preferences": ["account", "profile"], "/account/interface": ["account", "interface"], "/account/notifications": ["common", "notifications"], "/account/security": ["auth", "openTitle"], "/account/ssh-keys": ["auth", "openTitle"],
  "/forgot-password": ["auth", "forgotTitle"], "/reset-password": ["auth", "resetTitle"], "/verify-email": ["auth", "verifyEmailTitle"],
};
const fixtureHeadings: Record<string, string> = {
  "/admin/organizations/infra": "infra",
  "/projects/00000000000040008000000000000001": "Roadmap",
  "/alice/demo/forum/1": "How should we handle reconnects?", "/alice/demo/wiki/Home": "Home",
};
function expectedTitle(locale: string, route: string): string {
  if (route === "/alice") return `${translated(locale, "account", "publicProfile")} · alice · OpenGit`;
  if (route === "/alice/demo/forum" || route === "/alice/demo/forum/1") {
    return `${route.endsWith("/1") ? "#1 · " : ""}alice/demo · ${translated(locale, "repository", "forum")} · OpenGit`;
  }
  if (route === "/alice/demo/wiki" || route === "/alice/demo/wiki/Home") {
    return `${route.endsWith("/Home") ? "Home · " : ""}alice/demo · ${translated(locale, "repository", "wiki")} · OpenGit`;
  }
  if (route === "/alice/demo/tags") return `alice/demo · ${translated(locale, "repository", "tags")} · OpenGit`;
  if (route === "/alice/demo/settings?tab=access") return `alice/demo · ${translated(locale, "repository", "settings")} · OpenGit`;
  const keyByRoute: Record<string, [string, string, Record<string, string>?]> = {
    "/": ["common", "home"], "/explore": ["repository", "repositories"], "/search": ["search", "page_title"],
    "/stars": ["common", "stars"],
    "/alice/demo": ["repository", "overview_title", { name: "alice/demo" }],
    "/alice/demo/stats": ["repository", "code_statistics_title", { name: "alice/demo" }],
    "/admin/organizations": ["admin", "organizationsTitle"], "/admin/projects": ["admin", "projectsTitle"],
    "/admin/repositories": ["admin", "repositoriesTitle"],
    "/admin/organizations/infra": ["admin", "organizationDetailTitle", { org: "infra" }],
    "/admin/operations": ["admin", "operations"], "/admin/users": ["admin", "usersTitle"],
    "/alice/demo/commits": ["history", "page_title", { name: "alice/demo" }],
    "/alice/demo/commit/9f3a1c2111111111111111111111111111111111": ["commit", "page_title", { name: "alice/demo", sha: "9f3a1c2" }],
    "/alice/demo/tree/crates/core/src/activity.rs": ["repository", "tree_title", { path: "alice/demo/crates/core/src/activity.rs" }],
    "/alice/demo/issues": ["issues", "issues"],
    "/alice/demo/issues/42": ["issues", "detail_title", { number: "42" }],
    "/alice/demo/pulls": ["reviews", "merge_requests_title"],
    "/alice/demo/pulls/43": ["reviews", "detail_title", { number: "43" }],
    "/alice/demo/releases": ["releases", "releases"],
    "/alice/demo/releases/v1.7.2": ["releases", "detail_title", { tag: "v1.7.2" }],
    "/notifications": ["notifications", "title"], "/organizations": ["directory", "organizations"], "/organizations/new": ["directory", "create_organization"],
    "/infra": ["directory", "organization_page_title", { org: "infra" }],
    "/infra?tab=members": ["directory", "members_title", { org: "infra" }],
    "/infra?tab=teams": ["directory", "teams_title", { org: "infra" }],
    "/infra?tab=settings": ["directory", "organization_settings_title", { org: "infra" }],
    "/infra?tab=notifications": ["directory", "organization_notifications_title", { org: "infra" }],
    "/admin/health": ["admin", "health"], "/account/audit": ["common", "audit"],
    "/admin/settings": ["admin", "settingsTitle"], "/admin/settings?section=mail": ["admin", "settingsTitle"],
    "/login": ["auth", "loginTitle"], "/register": ["auth", "createTitle"],
    "/activate": ["auth", "activateTitle"], "/account/preferences": ["account", "profile"], "/account/interface": ["account", "interface"], "/account/notifications": ["notifications", "title"],
    "/account/security": ["auth", "loginTitle"], "/account/ssh-keys": ["auth", "loginTitle"],
    "/account/tokens": ["account", "tokensTitle"], "/projects": ["directory", "projects_heading"], "/projects/00000000000040008000000000000001": ["common", "projectBoardTitle", { name: "Roadmap" }],
    "/forgot-password": ["auth", "forgotTitle"], "/reset-password": ["auth", "resetTitle"], "/verify-email": ["auth", "verifyEmailTitle"],
  };
  const [domain, key, values] = keyByRoute[route];
  return `${translated(locale, domain, key, values)} · OpenGit`;
}
const hydrationError = /hydration|didn.t match|server rendered|MISSING_MESSAGE|INVALID_MESSAGE|ENVIRONMENT_FALLBACK/i;

test("the bilingual route manifest covers every current page", () => {
  function pages(directory: string): string[] {
    return readdirSync(path.join(process.cwd(), "app", directory), { withFileTypes: true }).flatMap(entry => {
      const name = path.posix.join(directory, entry.name);
      return entry.isDirectory() ? pages(name) : entry.name === "page.tsx" ? [name] : [];
    });
  }
  const routes = [...i18nRoutes, ...liveOnlyRoutes];
  expect(new Set(routes.map(([, route]) => route)).size).toBe(routes.length);
  expect([...new Set(routes.map(([source]) => source))].sort()).toEqual(pages("").sort());
});

for (const locale of ["en", "zh-CN"] as const) test.describe(`fixture ${locale}`, () => {
  test.use({ locale });
  test.skip(!fixture, "Fixture routing is verified independently of the real TLS runner.");

  test("serves the translated initial HTML and metadata without JavaScript", async ({ request }) => {
    const response = await request.get("/login", { headers: { "accept-language": locale } });
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toContain(`<html lang="${locale}"`);
    expect(html).toContain(locale === "en" ? "Open a session" : "登录 OpenGit");
    expect(html).toMatch(locale === "en" ? /<title>OpenGit session · OpenGit<\/title>/ : /<title>OpenGit 登录 · OpenGit<\/title>/);
  });

  test("localizes failed account recovery and verification requests", async ({ page }) => {
    await page.route("**/api/auth/**", route => route.fulfill({ status: 503, json: {} }));
    for (const route of ["/forgot-password", "/reset-password", "/verify-email"]) {
      await page.goto(route);
      if (route === "/forgot-password") await page.locator("#forgot-email").fill("demo@example.org");
      if (route === "/verify-email") await page.locator("#email-token").fill("demo-token");
      if (route === "/reset-password") {
        await page.locator("#reset-token").fill("demo-token");
        await page.locator("#reset-password").fill("demo-input");
        await page.locator("#reset-confirmation").fill("demo-input");
      }
      await page.locator("form button[type=submit]").click();
      await expect(page.locator("form [role=alert]")).toHaveText(translated(locale, "auth", "actionFailure"));
    }
  });

  for (const [, route] of i18nRoutes) test(`renders ${route} without hydration errors or horizontal overflow`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error" && hydrationError.test(message.text())) errors.push(message.text()); });
    expect((await page.goto(route))?.status(), route).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toBeVisible();
    if (route in routeHeadings) {
      const [domain, key] = routeHeadings[route];
      await expect(page.locator("h1")).toContainText(translated(locale, domain, key));
    } else if (route in fixtureHeadings) await expect(page.locator("h1")).toHaveText(fixtureHeadings[route]);
    else if (route.endsWith("/issues/42")) await expect(page.locator("h1")).toContainText("SSE reconnect");
    else if (route === "/alice") await expect(page.locator("h1")).toHaveText("Alice Chen");
    else if (route.includes("/commit/")) await expect(page.locator("h1")).toHaveText("Filter events by cursor");
    else if (route.endsWith("/pulls/43")) await expect(page.locator("h1")).toContainText("Fix event replay");
    else if (route.includes("/releases/")) await expect(page.locator("h1")).toHaveText("Resource explorer");
    else if (route === "/infra") await expect(page.locator("h1")).toHaveText("infra");
    else await expect(page.locator("h1")).toContainText("demo");
    await expect(page).toHaveTitle(expectedTitle(locale, route));
    if (route.startsWith("/alice/demo/forum") || route.startsWith("/alice/demo/wiki")) {
      const forum = route.startsWith("/alice/demo/forum");
      const section = forum ? "forum" : "wiki";
      const tab = page.locator(`nav a[href="/alice/demo/${section}"]`);
      await expect(tab).toHaveAttribute("aria-current", "page");
      await expect(tab).toHaveText(translated(locale, "repository", section));
      await expect(page.getByRole("main")).toContainText(translated(locale, "knowledge", "demo"));
      await expect(page.getByRole("main")).toContainText(translated(locale, "home", forum ? "time_min" : "time_hr", { count: forum ? "18" : "2" }));
      if (forum) await expect(page.getByRole("main")).toContainText(translated(locale, "knowledge", "general"));
    }
    if (route === "/account/tokens") {
      const en = locale === "en";
      const create = en ? "Create token" : "创建令牌";
      const open = page.getByRole("button", { name: create, exact: true });
      const dialog = page.getByRole("dialog", { name: create });
      const name = page.getByLabel(en ? "Token name" : "令牌名称", { exact: true });
      await expect(name).toHaveCount(0);
      await expect(page.getByRole("heading", { name: en ? "No access tokens yet" : "暂无访问令牌" })).toBeVisible();
      await open.click();
      await expect(dialog).toBeVisible();
      await expect(name).toBeFocused();
      const picker = dialog.getByRole("combobox", { name: en ? "Expiration" : "有效期" });
      await expect(picker).toHaveText(en ? "30 days" : "30 天");
      await expect(dialog.locator("select")).toHaveCount(0);
      await picker.click();
      await expect(dialog.getByRole("option")).toHaveCount(5);
      await picker.press("Escape");
      await expect(dialog.getByRole("listbox")).toHaveCount(0);
      await picker.click();
      await dialog.getByRole("option", { name: en ? "Custom duration" : "自定义时长" }).click();
      await dialog.getByLabel(en ? "Duration in seconds" : "有效时长（秒）").fill("3600");
      await expect(dialog.getByRole("button", { name: en ? "Create" : "创建", exact: true })).toBeDisabled();
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await dialog.getByRole("button", { name: en ? "Cancel" : "取消" }).click();
      await expect(name).toHaveCount(0);
      await expect(open).toBeFocused();
    }
    if (route === "/admin/settings?section=mail") {
      await expect(page).toHaveURL(route);
      const admin = page.getByRole("navigation", { name: translated(locale, "admin", "admin_navigation"), exact: true });
      const mail = locale === "en" ? "System email" : "系统邮箱";
      await expect(admin.getByRole("link", { name: mail, exact: true })).toHaveCount(0);
      await expect(admin.getByRole("link", { name: translated(locale, "admin", "settingsTitle"), exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("link", { name: mail, exact: true })).toHaveAttribute("aria-current", "page");
      const edit = page.getByRole("button", { name: locale === "en" ? "Edit SMTP settings" : "编辑 SMTP 设置" });
      await expect(page.getByPlaceholder("smtp.example.org")).toHaveCount(0);
      await edit.click();
      await expect(page.getByPlaceholder("smtp.example.org")).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(edit).toBeFocused();
    }
    if (route === "/admin/repositories") {
      await expect(page.getByRole("button", { name: locale === "en" ? "New repository" : "新增仓库", exact: true })).toBeDisabled();
      await expect(page.getByRole("article", { name: "infra/tools" }).getByRole("link")).toHaveCount(0);
      await expect(page.getByRole("article", { name: "infra/legacy" })).toContainText(locale === "en" ? "Archived" : "已归档");
      await expect(page.getByRole("article", { name: "alice/demo" }).getByRole("link")).toHaveAttribute("href", "/alice/demo");
    }
    if (route === "/admin/users") {
      await expect(page.getByRole("article", { name: "alice", exact: true })).toContainText("alice@example.test");
    }
    if (route === "/admin/organizations/infra") {
      const actions = page.locator("header").filter({ has: page.locator("h1") }).getByRole("button");
      await expect(actions).toHaveCount(2);
      await expect(actions.nth(0)).toBeDisabled();
      await expect(actions.nth(1)).toBeDisabled();
      await expect(page.locator('a[href="/admin/projects?owner=infra&closed=1"]')).toBeVisible();
      await expect(page.locator('a[href="/admin/repositories?owner=infra"]')).toBeVisible();
    }
    if (route.endsWith("/settings?tab=access")) {
      await expect(page.getByRole("tab", { name: translated(locale, "repository", "access"), exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("region", { name: translated(locale, "directory", "repository_collaborators") })).toBeVisible();
    }
    if (route === "/") {
      const activity = page.getByRole("region", { name: translated(locale, "home", "recent_activity") });
      await expect(activity).toContainText(locale === "en" ? "pushed to branch main" : "推送到分支 main");
      await expect(activity).toContainText(locale === "en" ? "created branch fix/stream-retry" : "创建了分支 fix/stream-retry");
    }
    if (route === "/stars") {
      await expect(page.getByText(translated(locale, "repository", "stars_empty"))).toBeVisible();
      await page.getByLabel(translated(locale, "common", "account", { login: "alice" }), { exact: true }).click();
      const stars = page.getByRole("menuitem", { name: translated(locale, "common", "stars"), exact: true });
      await expect(stars).toHaveAttribute("href", "/stars");
      await expect(stars).toBeInViewport({ ratio: 1 });
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { message: route }).toBe(true);
    if (route === "/account/security" || route === "/account/ssh-keys") await expect(page).toHaveURL(/\/login$/);
    if (!["/login", "/activate", "/register", "/forgot-password", "/reset-password", "/verify-email", "/account/security", "/account/ssh-keys"].includes(route)) {
      await expect(page.getByRole("banner").getByRole("search")).toBeVisible();
    }
    expect(errors, route).toEqual([]);
  });

  for (const [, route] of liveOnlyRoutes) test(`protects live write route ${route} in fixture mode`, async ({ page }) => {
    expect((await page.goto(route))?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
  });

  test("searches Wiki and Forum in the selected language and resets an empty result", async ({ page }) => {
    const label = (key: string) => translated(locale, "knowledge", key);
    await page.goto("/alice/demo/forum");
    await page.getByRole("searchbox", { name: label("searchTopics") }).fill("fresh snapshot");
    await page.getByRole("button", { name: label("search"), exact: true }).click();
    await expect(page.getByRole("link", { name: /How should we handle reconnects/ })).toBeVisible();
    await page.getByRole("button", { name: label("closed"), exact: true }).click();
    await expect(page.getByText(label("noResults"))).toBeVisible();
    await page.getByRole("button", { name: label("reset") }).click();
    await expect(page.getByRole("searchbox", { name: label("searchTopics") })).toHaveValue("");
    await page.locator('nav a[href="/alice/demo/wiki"]').click();
    const search = page.getByRole("searchbox", { name: label("searchPages") });
    await search.fill("not-in-this-wiki");
    await search.press("Enter");
    await expect(page.getByText(label("noResults"))).toBeVisible();
    await page.getByRole("button", { name: label("reset") }).click();
    await page.locator('a[href="/alice/demo/wiki/Home"]').click();
    await expect(page.locator("article pre")).toHaveText(/cargo test --workspace/);
  });

  test("keeps user issue bodies and source code in their original language", async ({ page }) => {
    await page.goto("/alice/demo/issues/42");
    await expect(page.locator("h1")).toContainText("SSE reconnect");
    await expect(page.getByText("When the browser reconnects after a proxy timeout, the cursor can point past the last confirmed event.", { exact: false })).toBeVisible();
    await page.goto("/alice/demo/tree/crates/core/src/activity.rs");
    await expect(page.locator("pre")).toContainText("last_id: u64");
    await expect(page.locator("pre")).toContainText("open_repo_stream");
  });

  test("localizes missing-resource state without rewriting the route", async ({ page }) => {
    expect((await page.goto("/missing-i18n-resource?ref=main#original"))?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.getByRole("heading", { name: locale === "en" ? "Resource unavailable" : "资源不可用" })).toBeVisible();
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe("?ref=main#original");
  });
});

test.describe("demo language settings", () => {
  test.use({ locale: "en" });
  test.skip(!fixture, "Demo cookie has no authority in the real account setting.");
  test("updates the profile and shared header with a generated avatar", async ({ page }) => {
    await page.goto("/account/preferences");
    await expect(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
    const navigation = page.getByRole("navigation", { name: "Settings navigation" });
    await expect(navigation.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator('a[href="/account/credentials"], a[href="/account/security"], a[href="/account/ssh-keys"], input[type="password"], input[type="file"]')).toHaveCount(0);
    await expect(page.locator("#account-security, #session-heading")).toHaveCount(0);
    const profile = page.getByRole("img", { name: "Profile picture" }).locator("svg");
    const header = page.getByLabel("alice account", { exact: true }).locator("svg").first();
    const before = await profile.innerHTML();
    await page.getByRole("button", { name: "Generate random avatar" }).click();
    await expect.poll(() => profile.innerHTML()).not.toBe(before);
    const after = await profile.innerHTML();
    await expect.poll(() => header.innerHTML()).toBe(after);
    await page.reload();
    await expect.poll(() => profile.innerHTML()).toBe(after);
    await navigation.getByRole("link", { name: "Interface" }).click();
    await expect(page).toHaveURL("/account/interface");
    await navigation.getByRole("link", { name: "Notifications" }).click();
    await expect(page).toHaveURL("/account/notifications");
    const configure = page.getByRole("link", { name: "Configure system email" });
    await expect(configure).toHaveAttribute("href", "/admin/settings?section=mail");
    await configure.click();
    await expect(page).toHaveURL("/admin/settings?section=mail");
    await expect(page.getByRole("heading", { name: "SMTP settings", level: 2 })).toBeVisible();
  });

  test("persists a browser-only choice, preserves the current URL and restores auto", async ({ page, context }) => {
    await page.goto("/account/interface?from=demo#language");
    await expect(page.getByRole("heading", { name: "Interface" })).toBeVisible();
    await expect(page.getByText(/Demo settings apply to this browser only/)).toBeVisible();
    const navigation = page.getByRole("navigation", { name: "Settings navigation" });
    await expect(navigation.getByRole("link", { name: "Interface" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#language").getByRole("button")).toHaveCount(0);
    const side = await navigation.boundingBox();
    const language = await page.locator("#language").boundingBox();
    if (page.viewportSize()!.width >= 768) expect(side!.x + side!.width).toBeLessThan(language!.x);
    else expect(side!.y + side!.height).toBeLessThan(language!.y);
    const picker = page.getByRole("combobox", { name: "Language", exact: true });
    await expect(page.locator("#language select")).toHaveCount(0);
    await picker.click();
    await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(3);
    await expect(page.getByRole("option", { name: "Follow browser" })).toHaveAttribute("aria-selected", "true");
    await picker.press("ArrowDown");
    await picker.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(picker).toHaveText("Follow browser");
    await picker.click();
    await page.getByRole("option", { name: "简体中文", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("heading", { name: "界面偏好" })).toBeVisible();
    await expect(page.getByText("当前语言 · 简体中文")).toBeVisible();
    const notice = page.locator('[data-notify="success"]');
    await expect(notice.getByRole("status")).toHaveText("语言设置已保存。");
    await expect(notice).toHaveCSS("position", "fixed");
    await expect(notice).toHaveCSS("animation-name", "none");
    const box = (await notice.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeLessThan(50);
    expect(Math.abs(box.x + box.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(1);
    await expect(notice).toHaveCount(0, { timeout: 5000 });
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe("?from=demo#language");
    const cookie = (await context.cookies()).find(value => value.name === "opengit_demo_language");
    expect(cookie?.value).toBe("zh-CN");
    expect(cookie?.sameSite).toBe("Lax");
    await page.reload();
    await expect(page.getByRole("combobox", { name: "语言", exact: true })).toHaveText("简体中文");
    const chinesePicker = page.getByRole("combobox", { name: "语言", exact: true });
    await expect(chinesePicker).toBeEnabled();
    await chinesePicker.press("Home");
    await expect(page.getByRole("option", { name: "跟随浏览器" })).toBeVisible();
    await chinesePicker.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("combobox", { name: "Language", exact: true })).toHaveText("Follow browser");
    await notice.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(notice).toHaveCount(0);
  });

  test("keeps organization settings read-only in fixture mode", async ({ page }) => {
    await page.goto("/infra?tab=settings");
    await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Generate random icon" })).toBeDisabled();
    const navigation = page.getByRole("navigation", { name: "Organization settings navigation" });
    await expect(navigation.getByRole("link", { name: "Members", exact: true })).toHaveAttribute("href", "/infra?tab=members");
    await navigation.getByRole("link", { name: "Notifications", exact: true }).click();
    await expect(page).toHaveURL("/infra?tab=notifications");
    await expect(page.getByRole("checkbox", { name: "Email notifications for organization activity" })).toBeDisabled();
    await expect(page.getByText("FULL SESSION · READ ONLY DEMO")).toBeVisible();
  });
});
