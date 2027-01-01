/**
 * [INPUT]: 一次性 TLS OpenGit、真实 BFF、带邮箱的可丢弃账号和隔离故障控制入口。
 * [OUTPUT]: 共享顶栏与头像生成、公开资料弹窗保存通知与仓库空状态、凭证弹窗与设置导航、主题语言下拉、双语改密弹窗与窄屏重新登录和退出、双设备头像和语言持久化、设置页标题和刷新后单次通知、账号隔离、CSRF、故障草稿恢复与 Web 重启验收。
 * [POS]: 在一次性环境区分保存重试与整页读取重试，不读取或修改常驻集群。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
const enabled = process.env.OPENGIT_TEST_AUTH === "1" && Boolean(process.env.OPENGIT_TEST_CONTROL_URL);
if (process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && !enabled) throw new Error("Language acceptance requires disposable accounts and fault control.");
async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}
async function auth(request: APIRequestContext, route: string, data: Record<string, unknown> = {}) {
  return request.post(`/api/auth/${route}`, { headers: await proof(request), data });
}
async function register(request: APIRequestContext) {
  const account = { login: `lang-${randomUUID().slice(0, 12)}`, password: `${randomUUID()}-private` };
  const registration = { ...account, email: `${account.login}@example.test` };
  let response = await auth(request, "register", registration);
  if (response.status() === 429) {
    // 完整矩阵共享同一回环 IP。保留真实每分钟十次注册限制，等待窗口后只重试一次。
    test.info().setTimeout(90_000);
    await new Promise(resolve => setTimeout(resolve, 61_000));
    response = await auth(request, "register", registration);
  }
  expect(response.status()).toBe(201);
  return account;
}
async function save(request: APIRequestContext, language: string) {
  const response = await request.patch("/api/account/preferences", { headers: await proof(request), data: { language } });
  expect(response.status()).toBe(200);
  expect((await response.json()).data.language).toBe(language);
}
async function read(request: APIRequestContext, acceptLanguage = "en") {
  const response = await request.get("/api/account/preferences", { headers: { "accept-language": acceptLanguage } });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  return (await response.json()).data as { language: string; resolvedLanguage: string };
}
async function control(request: APIRequestContext, route: string, data = {}) {
  const response = await request.post(`${process.env.OPENGIT_TEST_CONTROL_URL}/${route}`, { data });
  expect(response.status()).toBe(200);
}

test.describe("real personal language preferences", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!enabled, "Personal language writes require the disposable TLS runner.");

  test("requires a session and rejects CSRF, bad languages, extra fields and oversized JSON", async ({ request }) => {
    expect((await request.get("/api/account/preferences")).status()).toBe(401);
    expect((await request.post("/api/account/avatar", { headers: await proof(request), data: {} })).status()).toBe(401);
    expect((await request.patch("/api/account/preferences", { data: { language: "en" } })).status()).toBe(401);
    await register(request);
    expect(await read(request, "zh-CN")).toEqual({ language: "auto", resolvedLanguage: "zh-CN" });
    const headers = await proof(request);
    expect((await request.post("/api/account/avatar", { headers: { origin: headers.origin }, data: {} })).status()).toBe(403);
    for (const data of [{ avatarSeed: "0".repeat(32) }, { login: "opengit" }, { image: "https://invalid.example" }]) {
      expect((await request.post("/api/account/avatar", { headers, data })).status()).toBe(400);
    }
    expect((await request.patch("/api/account/preferences", { headers: { origin: headers.origin }, data: { language: "en" } })).status()).toBe(403);
    expect((await request.patch("/api/account/preferences", { headers: { ...headers, origin: "https://invalid.example" }, data: { language: "en" } })).status()).toBe(403);
    for (const data of [{ language: "" }, { language: "zh-TW" }, { language: "EN" }, { language: null }, { language: "en", login: "opengit" }, {}, ["en"]]) {
      expect((await request.patch("/api/account/preferences", { headers, data })).status()).toBe(400);
    }
    expect((await request.patch("/api/account/preferences", { headers, data: { language: "x".repeat(600) } })).status()).toBe(413);
    expect(await read(request)).toEqual({ language: "auto", resolvedLanguage: "en" });
  });

  test("persists generated avatars and all languages across independent browser contexts", async ({ page, browser }) => {
    const account = await register(page.request);
    const other = await browser.newContext({ locale: "zh-CN", baseURL: test.info().project.use.baseURL as string, ignoreHTTPSErrors: true });
    try {
      expect((await auth(other.request, "login", account)).status()).toBe(200);
      const second = await other.newPage();
      await page.goto("/account/preferences");
      const avatar = page.getByRole("img", { name: "Profile picture" }).locator("svg");
      const previous = await avatar.innerHTML();
      const changed = page.waitForResponse(response => response.url().endsWith("/api/account/avatar") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Generate random avatar", exact: true }).click();
      expect((await changed).status()).toBe(200);
      await expect.poll(() => avatar.innerHTML()).not.toBe(previous);
      const picture = await avatar.innerHTML();
      await expect.poll(() => page.getByRole("banner").locator(".global-top-bar__account-trigger svg").first().innerHTML()).toBe(picture);
      await second.goto("/account/preferences");
      await expect.poll(() => second.locator("#profile [role=img] svg").innerHTML()).toBe(picture);
      for (const language of ["zh-CN", "en", "auto"]) {
        await save(page.request, language);
        expect((await read(other.request, "zh-CN")).language).toBe(language);
        await page.goto("/account/interface");
        await second.goto("/account/interface");
        await expect(page.locator("html")).toHaveAttribute("lang", language === "zh-CN" ? "zh-CN" : "en");
        await expect(second.locator("html")).toHaveAttribute("lang", language === "en" ? "en" : "zh-CN");
        await expect(second.locator("#language").getByRole("combobox")).toHaveText(language === "auto" ? "跟随浏览器" : language === "en" ? "English" : "简体中文");
      }
    } finally { await other.close(); }
  });

  test("keeps two account choices isolated when switching users in one browser", async ({ page, context }) => {
    const first = await register(page.request);
    await save(page.request, "zh-CN");
    const origin = test.info().project.use.baseURL as string;
    await context.addCookies([{ name: "opengit_demo_language", value: "en", url: origin }]);
    await page.goto("/account/preferences");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    expect((await auth(page.request, "logout")).status()).toBe(204);
    const second = await register(page.request);
    expect(await read(page.request)).toEqual({ language: "auto", resolvedLanguage: "en" });
    await save(page.request, "en");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect((await auth(page.request, "logout")).status()).toBe(204);
    expect((await auth(page.request, "login", first)).status()).toBe(200);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    expect((await read(page.request)).language).toBe("zh-CN");
    expect((await auth(page.request, "logout")).status()).toBe(204);
    expect((await auth(page.request, "login", second)).status()).toBe(200);
    expect((await read(page.request)).language).toBe("en");
  });

  test("saves from the real settings form while retaining path, query and fragment", async ({ page }) => {
    const account = await register(page.request);
    await page.goto("/account/preferences");
    await expect(page.getByText(`Signed in as ${account.login}.`, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Profile", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#profile")).toContainText("@" + account.login);
    await expect(page.locator("#profile")).toContainText("Personal account");
    await expect(page.locator("#profile")).toContainText("Set up email");
    await expect(page.locator("#language, input[type=file], input[type=password]")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Third-party credentials" })).toHaveAttribute("href", "/account/credentials");
    await expect(page.locator("#account-security, #session-heading")).toHaveCount(0);
    await page.getByRole("button", { name: "Edit public profile", exact: true }).click();
    const profile = page.getByRole("dialog", { name: "Edit public profile" });
    await expect(profile).toBeVisible();
    await expect(profile.getByText("Pinned repositories")).toHaveCount(0);
    const saveProfile = profile.getByRole("button", { name: "Save profile" });
    await expect(saveProfile).toBeDisabled();
    await profile.getByLabel("Bio", { exact: true }).fill("My public profile");
    await saveProfile.click();
    const notice = page.locator('[data-notify="success"]');
    await expect(notice).toHaveText("Public profile saved.");
    await expect(notice).toBeInViewport();
    await expect(notice.getByRole("status")).toHaveText("Public profile saved.");
    await notice.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(notice).toHaveCount(0);
    await expect(profile).toBeVisible();
    await expect(saveProfile).toBeDisabled();
    await page.goto(`/${account.login}`);
    await expect(page.getByText("My public profile", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Public repositories" }).getByRole("status")).toHaveText("No public repositories yet.");
    await page.getByRole("link", { name: "Edit public profile", exact: true }).click();
    await expect(page).toHaveURL("/account/preferences");
    await page.getByRole("link", { name: "Interface", exact: true }).click();
    await expect(page).toHaveURL("/account/interface");
    await page.goto("/account/interface?from=account#language");
    await expect(page.getByRole("link", { name: "Interface", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#language").getByRole("button")).toHaveCount(0);
    const response = page.waitForResponse(value => value.url().endsWith("/api/account/preferences") && value.request().method() === "PATCH");
    await page.getByRole("combobox", { name: "Language", exact: true }).click();
    await page.getByRole("option", { name: "简体中文", exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("heading", { name: "界面偏好" })).toBeVisible();
    await expect(notice).toHaveText("语言设置已保存。");
    await expect(page).toHaveTitle("界面偏好 · OpenGit");
    await page.reload();
    await expect(page.getByRole("combobox", { name: "语言", exact: true })).toBeEnabled();
    await expect(notice).toHaveCount(0);
    expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe("/account/interface?from=account#language");
    expect((await read(page.request)).language).toBe("zh-CN");
    await page.locator('a[href="/account/security"]').click();
    await expect(page).toHaveURL(/\/account\/security$/);
    await expect(page.locator('a[href="/account/credentials"]')).toBeVisible();
    await expect(page.getByRole("heading", { name: "账户安全", level: 1, exact: true })).toBeVisible();
    const changePassword = page.getByRole("button", { name: "修改密码", exact: true });
    await changePassword.click();
    const passwordDialog = page.getByRole("dialog", { name: "修改密码" });
    await passwordDialog.getByRole("button", { name: "修改密码", exact: true }).click();
    await expect(passwordDialog.getByRole("alert")).toHaveText("请输入当前密码。");
    await expect(passwordDialog.getByLabel("当前密码", { exact: true })).toBeFocused();
    await passwordDialog.getByRole("button", { name: "取消" }).click();
    await expect(passwordDialog).toHaveCount(0);
    await expect(changePassword).toBeFocused();
    await page.getByRole("link", { name: "第三方凭证管理" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("第三方凭证管理");
    await expect(page.getByRole("link", { name: "第三方凭证管理" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator('input[name="token"]')).toHaveCount(0);
    await page.getByRole("button", { name: "添加凭证", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator('input[name="token"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("link", { name: "界面偏好" }).click();
    await expect(page.locator("#language").getByRole("combobox")).toHaveText("简体中文");
  });

  test("changes the password from compact settings, signs in again and signs out", async ({ page }) => {
    const account = await register(page.request);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto("/");
    await page.getByLabel(account.login + " account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
    await expect(page).toHaveURL("/account/preferences");
    const current = page.getByLabel("Current password", { exact: true });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile");
    await expect(current).toBeHidden();
    await expect(page.getByRole("heading", { name: "Current session" })).toHaveCount(0);
    const security = page.getByRole("link", { name: "Account security", exact: true });
    await security.focus();
    await security.press("Enter");
    await expect(page).toHaveURL("/account/security");
    await expect(page.getByRole("region", { name: "Current session" }).locator("time")).toBeVisible();
    await expect(current).toHaveCount(0);
    const trigger = page.getByRole("button", { name: "Change password", exact: true });
    await trigger.focus();
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Change password" });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(current).toBeFocused();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const replacement = randomUUID();
    await current.fill(account.password);
    await dialog.getByLabel("New password", { exact: true }).fill(replacement);
    await dialog.getByLabel("Confirm password").fill(replacement);
    await dialog.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL("/login?passwordChanged=1");
    await expect(page.getByRole("status")).toContainText("Sign in again with your new password.");
    expect((await page.request.get("/api/session")).status()).toBe(401);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByLabel("Username or email", { exact: true }).fill(account.login);
    await page.getByLabel("Password", { exact: true }).fill(replacement);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.getByLabel(account.login + " account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
    await expect(page).toHaveURL("/account/preferences");
    await security.click();
    await page.getByRole("region", { name: "Current session" }).getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/account/preferences");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("shows real read failures and retains the selected draft until a successful retry", async ({ page }) => {
    await register(page.request);
    await save(page.request, "en");
    await page.goto("/account/interface");
    await control(page.request, "preferences-availability", { available: false });
    try {
      const failure = page.waitForResponse(value => value.url().endsWith("/api/account/preferences") && value.request().method() === "PATCH");
      await page.getByRole("combobox", { name: "Language", exact: true }).click();
      await page.getByRole("option", { name: "简体中文", exact: true }).click();
      expect((await failure).status()).toBe(502);
      await expect(page.locator("#language").getByRole("alert")).toHaveText("Language settings could not be saved. Your selection has been kept.");
      await expect(page.getByRole("combobox", { name: "Language", exact: true })).toHaveText("简体中文");
      await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
    } finally { await control(page.request, "preferences-availability", { available: true }); }
    expect((await read(page.request)).language).toBe("en");
    const retry = page.waitForResponse(value => value.url().endsWith("/api/account/preferences") && value.request().method() === "PATCH");
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    expect((await retry).status()).toBe(200);
    expect((await read(page.request)).language).toBe("zh-CN");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await control(page.request, "preferences-availability", { available: false });
    try {
      expect((await page.request.get("/api/account/preferences")).status()).toBe(502);
      await page.reload();
      await expect(page.locator("main").getByRole("alert")).toHaveText("Language settings could not be loaded. Please try again.");
      await expect(page.locator("#language").getByRole("combobox")).toHaveCount(0);
    } finally { await control(page.request, "preferences-availability", { available: true }); }
    const reload = page.waitForRequest(request => request.isNavigationRequest()
      && request.method() === "GET" && new URL(request.url()).pathname === "/account/interface");
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await reload;
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("combobox", { name: "语言", exact: true })).toHaveText("简体中文");
  });

  test("retains account preferences and the authenticated session across a Web restart", async ({ page }) => {
    await register(page.request);
    await save(page.request, "zh-CN");
    await page.goto("/account/interface");
    await control(page.request, "restart-web");
    expect((await read(page.request)).language).toBe("zh-CN");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("combobox", { name: "语言", exact: true })).toHaveText("简体中文");
  });
});
