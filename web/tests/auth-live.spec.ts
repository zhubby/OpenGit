/**
 * [INPUT]: runner 自有 TLS OpenGit、生产 BFF 与可丢弃账号。
 * [OUTPUT]: 默认管理员和占位邮箱、必填邮箱、用户名或邮箱登录、私有邮箱保存与响应丢失核对、个人令牌创建和撤销、改密弹窗校验与撤权、会话轮换与 CSRF 的真实验收。
 * [POS]: 仅完整隔离 runner 显式授权时写入，不操作已有集群。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { captureClipboard } from "./helpers/clipboard";
const enabled = process.env.OPENGIT_TEST_AUTH === "1";
if (process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && !enabled) throw new Error("Full acceptance requires disposable password-account fixtures.");
async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}
async function post(request: APIRequestContext, route: string, data: Record<string, unknown>) {
  return request.post(`/api/auth/${route}`, { headers: await proof(request), data });
}
const user = () => `web-${randomUUID().slice(0, 12)}`;
const secret = () => `${randomUUID()}-private`;
const address = (login: string) => `${login}+git@example.test`;
const emailApi = "/api/account/email";

test.describe("real password authentication", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!enabled, "Password account mutation requires the disposable integration runner.");

  test("signs in with the initial administrator through the browser", async ({ page, context }) => {
    await page.goto("/login");
    await expect(page.getByText(/initial administrator is opengit/)).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Keep me signed in for 30 days" })).toBeChecked();
    await page.getByLabel("Username or email", { exact: true }).fill("opengit");
    await page.getByLabel("Password", { exact: true }).fill("opengit");
    const beforeLogin = Date.now() / 1000;
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.getByLabel("opengit account").click();
    await page.locator('a[href="/account/preferences"]').click();
    const placeholder = page.getByRole("textbox", { name: "Account email", exact: true });
    await expect(placeholder).toHaveValue(/^[a-f0-9]{32}@users\.invalid$/);
    await expect(page.getByText(/This is a placeholder/)).toBeVisible();
    const assigned = await placeholder.inputValue();
    await page.locator('a[href="/account/security"]').click();
    await expect(page.locator('a[href="/account/credentials"]')).toBeVisible();
    await expect(page.getByRole("heading", { name: "Account security" })).toBeVisible();
    await expect(page.getByText("Change the initial administrator password before sharing remote access.")).toBeVisible();
    const session = (await context.cookies()).find(value => value.name === "__Host-opengit_session");
    expect(session?.httpOnly && session.secure).toBe(true);
    const lifetime = 30 * 24 * 60 * 60;
    expect(session?.expires).toBeGreaterThanOrEqual(Math.floor(beforeLogin) + lifetime - 1);
    expect(session?.expires).toBeLessThanOrEqual(Date.now() / 1000 + lifetime + 1);
    const response = await post(context.request, "login", { login: assigned, password: "opengit" });
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.data.login).toBe("opengit");
    expect(payload.data.admin).toBe(true);
    expect(payload.data).not.toHaveProperty("token");
    expect(await response.text()).not.toMatch(/og_[0-9a-f]{64}/);
    expect((await context.cookies()).find(value => value.name === "__Host-opengit_session")?.value).not.toBe(session?.value);
  });

  test("registers with an email and signs in by email without a persistent cookie at a compact viewport", async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const login = user(); const password = secret();
    await page.goto("/login");
    await page.getByRole("link", { name: /Create account/ }).click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByRole("heading", { name: "Create an account", exact: true })).toBeVisible();
    await page.getByLabel("Username", { exact: true }).fill(login);
    await expect(page.getByLabel("Username", { exact: true })).toHaveValue(login);
    const email = page.getByLabel("Email address", { exact: true });
    await expect(email).toHaveAttribute("type", "email");
    await expect(email).toHaveAttribute("required", "");
    await email.fill(address(login));
    await page.getByLabel("New password", { exact: true }).fill(password);
    await page.getByLabel("Confirm password", { exact: true }).fill("different password");
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await expect(page.getByRole("form", { name: "Create account" }).getByRole("alert")).toHaveText("Passwords do not match.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByLabel("Confirm password", { exact: true }).fill(password);
    const registration = page.waitForResponse(value => value.url().endsWith("/api/auth/register"));
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    const response = await registration;
    expect(response.status()).toBe(201);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("region", { name: "Home summary" })).toContainText(login);
    await page.getByLabel(`${login} account`).click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    const remember = page.getByRole("checkbox", { name: "Keep me signed in for 30 days" });
    await expect(remember).toBeChecked();
    await remember.uncheck();
    await page.getByRole("tab", { name: "Personal token login" }).click();
    await expect(remember).not.toBeChecked();
    await page.getByRole("tab", { name: "Password login" }).click();
    await expect(remember).not.toBeChecked();
    await page.getByLabel("Username or email", { exact: true }).fill(address(login).toUpperCase());
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("region", { name: "Home summary" })).toContainText(login);
    expect((await context.cookies()).find(value => value.name === "__Host-opengit_session")?.expires).toBe(-1);
  });

  test("rejects invalid credentials, duplicate users and role injection", async ({ request }) => {
    const login = user(); const password = secret();
    expect((await post(request, "register", { login, password })).status()).toBe(400);
    for (const email of ["", "@example.test", "bad@users.invalid", "bad@@example.test", "a\nb@example.test", "a".repeat(65) + "@example.test"]) {
      expect((await post(request, "register", { login, email, password })).status()).toBe(400);
    }
    const email = address(login);
    const created = await post(request, "register", { login, email, password });
    expect(created.status()).toBe(201);
    expect((await created.json()).data.admin).toBe(false);
    expect((await post(request, "register", { login: login.toUpperCase(), email: address(user()), password })).status()).toBe(409);
    expect((await post(request, "register", { login: user(), email: email.toUpperCase(), password })).status()).toBe(409);
    expect((await post(request, "register", { login: user(), email, password, admin: true })).status()).toBe(400);
    expect((await post(request, "register", { login: user(), email, password, remember: true })).status()).toBe(400);
    expect((await post(request, "login", { login, email, password })).status()).toBe(400);
    expect((await post(request, "login", { login, password, remember: "false" })).status()).toBe(400);
    for (const data of [{ login, password: "wrong password" }, { login: user(), password: "wrong password" },
      { login: email, password: "wrong password" }, { login: address(user()), password }]) {
      const response = await post(request, "login", data);
      expect(response.status()).toBe(401);
      expect(await response.text()).not.toContain(data.password);
    }
    expect((await post(request, "register", { login: user(), email, password: "密".repeat(86) })).status()).toBe(400);
    expect((await post(request, "login", { login, password: "x".repeat(9000) })).status()).toBe(413);
  });

  test("keeps the account email private and updates login without changing notifications", async ({ page }) => {
    const { request } = page;
    const login = user(); const password = secret();
    const email = address(login);
    const next = address(user());
    expect((await request.get(emailApi)).status()).toBe(401);
    expect((await request.patch(emailApi, { data: { email } })).status()).toBe(401);
    expect((await post(request, "register", { login, email: ` ${email.toUpperCase()} `, password })).status()).toBe(201);
    const original = await request.get(emailApi);
    expect(original.headers()["cache-control"]).toContain("no-store");
    expect((await original.json()).data).toEqual({ email, placeholder: false });
    const profile = await request.get("/api/users/" + login);
    expect(profile.status()).toBe(200);
    expect(await profile.text()).not.toContain(email);
    const before = (await (await request.get("/api/account/notifications")).json()).data;
    expect(before.email).toBe("");
    const headers = await proof(request);
    expect((await request.get(emailApi + "?login=opengit")).status()).toBe(400);
    expect((await request.patch(emailApi, { data: { email: next } })).status()).toBe(403);
    for (const data of [{ email: next, login: "opengit" }, { email: next, placeholder: true }, { email: "" }, { email: "x@users.invalid" }]) {
      expect((await request.patch(emailApi, { headers, data })).status()).toBe(400);
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/account/preferences");
    const field = page.getByRole("textbox", { name: "Account email", exact: true });
    await expect(field).toHaveValue(email);
    let writes = 0;
    await page.route("**" + emailApi, async route => {
      if (route.request().method() !== "PATCH") return route.continue();
      writes++;
      expect((await route.fetch()).status()).toBe(200);
      await route.abort("failed");
    });
    await field.fill(next.toUpperCase());
    await page.getByRole("button", { name: "Save email" }).click();
    await expect(page.getByRole("button", { name: "Check saved email" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save email" })).toBeDisabled();
    await page.getByRole("button", { name: "Check saved email" }).press("Enter");
    await expect(page.locator('[data-notify="success"]')).toHaveText("Account email saved.");
    expect(writes).toBe(1);
    await expect(field).toHaveValue(next);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.reload();
    await expect(field).toHaveValue(next);
    expect((await (await request.get("/api/account/notifications")).json()).data).toEqual(before);
    expect((await post(request, "logout", {})).status()).toBe(204);
    expect((await post(request, "login", { login: email, password })).status()).toBe(401);
    const current = await post(request, "login", { login: next, password });
    expect(current.status()).toBe(200);
    expect((await current.json()).data.login).toBe(login);
    expect((await post(request, "login", { login: login.toUpperCase(), password })).status()).toBe(200);
  });

  test("creates and revokes a personal access token from the dialog", async ({ page, request }) => {
    const api = "/api/account/tokens";
    const login = user();
    const name = "ddddddddd";
    const ttl = "2592000";
    expect((await request.get(api)).status()).toBe(401);
    expect((await post(page.request, "register", { login, email: address(login), password: secret() })).status()).toBe(201);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/account/tokens");
    await expect(page.getByRole("heading", { name: "Access tokens", level: 1 })).toBeVisible();
    const dialog = page.getByRole("dialog");
    const button = (label: string) => dialog.getByRole("button", { name: label, exact: true });
    const field = page.getByLabel("Token name", { exact: true });
    await expect(field).toHaveCount(0);
    await page.getByRole("button", { name: "Create token", exact: true }).click();
    await expect(dialog).toHaveAccessibleName("Create token");
    await field.fill(name);
    const expiration = dialog.getByRole("combobox", { name: "Expiration" });
    await expect(expiration).toHaveText("30 days");
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

    // 仅第一次提交还原旧页面的缺字段请求，让真实接口校验失败，随后沿用草稿重试。
    await page.route("**" + api, route => route.continue({ postData: JSON.stringify({ name, ttl }) }), { times: 1 });
    async function submit() {
      const response = page.waitForResponse(value => value.url().endsWith(api) && value.request().method() === "POST");
      await button("Create").click();
      return response;
    }
    expect((await submit()).status()).toBe(400);
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(field).toHaveValue(name);
    await expect(expiration).toHaveText("30 days");
    const before = Math.floor(Date.now() / 1000);
    const created = await submit();
    expect(created.status()).toBe(201);
    expect(created.request().postDataJSON()).toEqual({ name, ttl, repo: "", role: "5", service: false, scopes: [] });
    expect(created.headers()["cache-control"]).toContain("no-store");
    const { id, expires } = (await created.json()).data;
    expect(Number(expires)).toBeGreaterThanOrEqual(before + Number(ttl));
    expect(Number(expires)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + Number(ttl));
    await expect(dialog).toHaveAccessibleName("Token created");
    const result = dialog.getByRole("textbox", { name: "Personal access token", exact: true });
    const token = await result.inputValue();
    expect(/^og_[a-f0-9]{64}$/.test(token)).toBe(true);
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }));
    await button("Copy token").click();
    await expect(dialog.getByRole("alert")).toContainText("copy it manually");
    expect(await result.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, token.length]);
    const copied = await captureClipboard(page);
    await button("Copy token").click();
    await expect(button("Copied")).toBeVisible();
    expect((await copied()) === token).toBe(true);
    await button("Done").click();
    await expect(result).toHaveCount(0);
    expect((await page.content()).includes(token)).toBe(false);

    const row = page.getByRole("listitem").filter({ hasText: name });
    const expiry = row.locator(`time[datetime="${new Date(Number(expires) * 1000).toISOString()}"]`);
    await expect(expiry).toBeVisible();
    // Playwright 的 request fixture 使用独立 Cookie，凭据只在内存中传给登录接口。
    expect((await post(request, "session", { token })).status()).toBe(200);
    expect((await request.get("/api/session")).status()).toBe(200);
    await page.reload();
    await expect(expiry).toBeVisible();
    expect((await page.content()).includes(token)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await row.getByRole("button", { name: "Revoke" }).click();
    await expect(dialog).toHaveAccessibleName("Revoke token");
    await expect(dialog).toContainText(name);
    const revoked = page.waitForResponse(value => value.url().endsWith(api + "?id=" + id) && value.request().method() === "DELETE");
    await button("Revoke token").click();
    expect((await revoked).status()).toBe(204);
    await expect(row).toHaveCount(0);
    expect((await request.get("/api/session")).status()).toBe(401);
    const remaining = await page.request.get(api);
    expect(remaining.status()).toBe(200);
    expect((await remaining.json()).data.tokens.some((item: { id: string }) => item.id === id)).toBe(false);
  });

  test("changing a password revokes both the current and other browser sessions", async ({ page, browser }) => {
    const login = user(); const password = secret(); const replacement = secret();
    expect((await post(page.request, "register", { login, email: address(login), password })).status()).toBe(201);
    const other = await browser.newContext({ locale: "en", baseURL: test.info().project.use.baseURL as string, ignoreHTTPSErrors: true });
    try {
      expect((await post(other.request, "login", { login, password })).status()).toBe(200);
      await page.goto("/account/security");
      const trigger = page.getByRole("button", { name: "Change password", exact: true });
      const dialog = page.getByRole("dialog", { name: "Change password" });
      const current = dialog.getByLabel("Current password", { exact: true });
      const next = dialog.getByLabel("New password", { exact: true });
      const confirmation = dialog.getByLabel("Confirm password", { exact: true });
      const submit = dialog.getByRole("button", { name: "Change password", exact: true });
      await expect(page.locator("#current-password")).toHaveCount(0);
      await trigger.click();
      await expect(current).toBeFocused();
      await submit.click();
      await expect(current).toHaveAccessibleDescription("Enter your current password.");
      await expect(current).toBeFocused();
      await current.fill(password);
      await submit.click();
      await expect(next).toHaveAccessibleDescription("Enter a new password.");
      await next.fill(replacement);
      await submit.click();
      await expect(confirmation).toHaveAccessibleDescription("Confirm your new password.");
      await confirmation.fill("different password");
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText("Passwords do not match.");
      await expect(confirmation).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.click();
      for (const field of [current, next, confirmation]) await expect(field).toHaveValue("");
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(trigger).toBeFocused();
      await trigger.click();
      await current.fill(password);
      await next.fill(replacement);
      await confirmation.fill(replacement);
      await submit.click();
      await expect(page).toHaveURL("/login?passwordChanged=1");
      await expect(page.getByRole("status")).toContainText("Password changed.");
      await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
      expect((await page.request.get("/api/session")).status()).toBe(401);
      expect((await other.request.get("/api/session")).status()).toBe(401);
      expect((await page.request.get("/api/repos")).status()).toBe(401);
      expect((await other.request.get("/api/repos")).status()).toBe(401);
      expect((await post(other.request, "login", { login, password })).status()).toBe(401);
      expect((await post(other.request, "login", { login, password: replacement })).status()).toBe(200);
    } finally { await other.close(); }
  });

  test("requires same-origin CSRF proof for every password mutation", async ({ request }) => {
    for (const route of ["login", "register", "password"]) {
      const headers = await proof(request);
      const response = await request.post(`/api/auth/${route}`, { headers: { origin: headers.origin }, data: { login: user(), password: secret() } });
      expect(response.status()).toBe(403);
      expect((await response.json()).error.code).toBe("CSRF_REQUIRED");
      const crossOrigin = await request.post(`/api/auth/${route}`, { headers: { ...headers, origin: "https://invalid.example" }, data: { login: user(), password: secret() } });
      expect(crossOrigin.status()).toBe(403);
    }
  });
});
