/**
 * [INPUT]: 一次性 TLS OpenGit、真实 BFF、可丢弃账号和隔离故障控制入口。
 * [OUTPUT]: 账户菜单、凭证弹窗与设置面板导航、改密后重新登录和退出、双设备语言持久化、设置页标题和单次保存提示、账号隔离、CSRF、故障草稿恢复与 Web 重启验收。
 * [POS]: 仅完整真实 runner 授权写入自有环境，不读取或修改常驻集群。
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
  let response = await auth(request, "register", account);
  if (response.status() === 429) {
    // 完整矩阵共享同一回环 IP。保留真实每分钟十次注册限制，等待窗口后只重试一次。
    test.info().setTimeout(90_000);
    await new Promise(resolve => setTimeout(resolve, 61_000));
    response = await auth(request, "register", account);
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
    expect((await request.patch("/api/account/preferences", { data: { language: "en" } })).status()).toBe(401);
    await register(request);
    expect(await read(request, "zh-CN")).toEqual({ language: "auto", resolvedLanguage: "zh-CN" });
    const headers = await proof(request);
    expect((await request.patch("/api/account/preferences", { headers: { origin: headers.origin }, data: { language: "en" } })).status()).toBe(403);
    expect((await request.patch("/api/account/preferences", { headers: { ...headers, origin: "https://invalid.example" }, data: { language: "en" } })).status()).toBe(403);
    for (const data of [{ language: "" }, { language: "zh-TW" }, { language: "EN" }, { language: null }, { language: "en", login: "opengit" }, {}, ["en"]]) {
      expect((await request.patch("/api/account/preferences", { headers, data })).status()).toBe(400);
    }
    expect((await request.patch("/api/account/preferences", { headers, data: { language: "x".repeat(600) } })).status()).toBe(413);
    expect(await read(request)).toEqual({ language: "auto", resolvedLanguage: "en" });
  });

  test("persists auto, English and simplified Chinese across independent browser contexts", async ({ page, browser }) => {
    const account = await register(page.request);
    const other = await browser.newContext({ locale: "zh-CN", baseURL: test.info().project.use.baseURL as string, ignoreHTTPSErrors: true });
    try {
      expect((await auth(other.request, "login", account)).status()).toBe(200);
      const second = await other.newPage();
      for (const language of ["zh-CN", "en", "auto"]) {
        await save(page.request, language);
        expect((await read(other.request, "zh-CN")).language).toBe(language);
        await page.goto("/account/preferences");
        await second.goto("/account/preferences");
        await expect(page.locator("html")).toHaveAttribute("lang", language === "zh-CN" ? "zh-CN" : "en");
        await expect(second.locator("html")).toHaveAttribute("lang", language === "en" ? "en" : "zh-CN");
        await expect(second.locator("#account-language")).toHaveValue(language);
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
    await page.goto("/account/preferences?from=account#language");
    await expect(page.getByText(`Signed in as ${account.login}.`, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Overview", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "Third-party credentials" })).toHaveAttribute("href", "/account/credentials");
    await expect(page.locator("#account-security time")).toBeVisible();
    await page.getByLabel("Language", { exact: true }).selectOption("zh-CN");
    const response = page.waitForResponse(value => value.url().endsWith("/api/account/preferences") && value.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save settings", exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("heading", { name: "个人设置" })).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("语言设置已保存。");
    await expect(page).toHaveTitle("个人设置 · OpenGit");
    await page.reload();
    await expect(page.getByLabel("语言", { exact: true })).toBeEnabled();
    await expect(page.getByRole("status")).toHaveCount(0);
    expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe("/account/preferences?from=account#language");
    expect((await read(page.request)).language).toBe("zh-CN");
    await page.locator('a[href="/account/security"]').click();
    await expect(page).toHaveURL(/\/account\/security$/);
    await expect(page.locator('a[href="/account/credentials"]')).toBeVisible();
    await expect(page.getByRole("heading", { name: "账户安全", level: 1, exact: true })).toBeVisible();
    await page.getByRole("link", { name: "第三方凭证管理" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("第三方凭证管理");
    await expect(page.getByRole("link", { name: "第三方凭证管理" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator('input[name="token"]')).toHaveCount(0);
    await page.getByRole("button", { name: "添加凭证", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator('input[name="token"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("link", { name: "概览" }).click();
    await expect(page.locator("#account-language")).toHaveValue("zh-CN");
  });

  test("changes the password from compact settings, signs in again and signs out", async ({ page }) => {
    const account = await register(page.request);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto("/");
    await page.getByLabel(account.login + " account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
    await expect(page).toHaveURL("/account/preferences");
    const current = page.getByLabel("Current password", { exact: true });
    const saveSettings = page.getByRole("button", { name: "Save settings" });
    await expect(saveSettings).toBeEnabled();
    await expect(current).toBeHidden();
    await saveSettings.press("Tab");
    await expect(page.locator("#account-security summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(current).toBeVisible();
    const replacement = randomUUID();
    await current.fill(account.password);
    await page.getByLabel("New password", { exact: true }).fill(replacement);
    await page.getByLabel("Confirm password").fill(replacement);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL("/login?passwordChanged=1");
    await expect(page.getByRole("status")).toContainText("Sign in again with your new password.");
    expect((await page.request.get("/api/session")).status()).toBe(401);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByLabel("Username", { exact: true }).fill(account.login);
    await page.getByLabel("Password", { exact: true }).fill(replacement);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
    await page.getByLabel(account.login + " account", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
    await expect(page).toHaveURL("/account/preferences");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/account/preferences");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("shows real read failures and retains the selected draft until a successful retry", async ({ page }) => {
    await register(page.request);
    await save(page.request, "en");
    await page.goto("/account/preferences");
    await page.getByLabel("Language", { exact: true }).selectOption("zh-CN");
    await control(page.request, "preferences-availability", { available: false });
    try {
      const failure = page.waitForResponse(value => value.url().endsWith("/api/account/preferences") && value.request().method() === "PATCH");
      await page.getByRole("button", { name: "Save settings", exact: true }).click();
      expect((await failure).status()).toBe(502);
      await expect(page.getByRole("form", { name: "Personal settings" }).getByRole("alert")).toHaveText("Language settings could not be saved. Your selection has been kept.");
      await expect(page.getByLabel("Language", { exact: true })).toHaveValue("zh-CN");
      await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeEnabled();
    } finally { await control(page.request, "preferences-availability", { available: true }); }
    expect((await read(page.request)).language).toBe("en");
    const retry = page.waitForResponse(value => value.url().endsWith("/api/account/preferences") && value.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save settings", exact: true }).click();
    expect((await retry).status()).toBe(200);
    expect((await read(page.request)).language).toBe("zh-CN");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await control(page.request, "preferences-availability", { available: false });
    try {
      expect((await page.request.get("/api/account/preferences")).status()).toBe(502);
      await page.reload();
      await expect(page.locator("main").getByRole("alert")).toHaveText("Language settings could not be loaded. Please try again.");
      await expect(page.locator("#account-language")).toHaveCount(0);
    } finally { await control(page.request, "preferences-availability", { available: true }); }
    await page.getByRole("link", { name: "Try again", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByLabel("语言", { exact: true })).toHaveValue("zh-CN");
  });

  test("retains account preferences and the authenticated session across a Web restart", async ({ page }) => {
    await register(page.request);
    await save(page.request, "zh-CN");
    await page.goto("/account/preferences");
    await control(page.request, "restart-web");
    expect((await read(page.request)).language).toBe("zh-CN");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByLabel("语言", { exact: true })).toHaveValue("zh-CN");
  });
});
