/**
 * [INPUT]: 独立 TLS 服务、真实仓库、可丢弃用户与进程控制入口。
 * [OUTPUT]: 双语、三种视口、两种动效的冷启动导航与水合追踪、水合前展开双语议题编辑、键盘路径与失败恢复、请求追踪和附件回读。
 * [POS]: 仅操作本地验收实例，分页的第一次失败由浏览器注入，重试读取真实服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page, type APIRequestContext, type Response } from "@playwright/test";

const repo = process.env.OPENGIT_TEST_REPO;
const control = process.env.OPENGIT_TEST_CONTROL_URL;
const baseURL = process.env.OPENGIT_TEST_URL;
const owner = process.env.OPENGIT_TEST_TOKEN_FILE;
const reader = process.env.OPENGIT_TEST_READER_TOKEN_FILE;
const enabled = !!(repo && control && owner && reader && baseURL && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && !enabled) throw new Error("Missing disposable interaction environment.");
test.skip(!enabled, "Requires disposable TLS environment.");
test.use({ ignoreHTTPSErrors: true });
const issues = `/api/repos/${repo}/issues`;

async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token };
}
async function login(request: APIRequestContext, file: string) {
  const response = await request.post("/api/auth/session", {
    headers: await proof(request), data: { token: readFileSync(file, "utf8").trim() },
  });
  expect(response.status()).toBe(200);
}
async function trace(page: Page, response: Response, status: number) {
  expect(response.status()).toBe(status);
  const id = response.headers()["x-request-id"];
  expect(id).toMatch(/^[\w.-]{1,96}$/);
  expect((await response.json()).error.requestId).toBe(id);
  await expect(page.locator("code").filter({ hasText: id })).toBeVisible();
  return id;
}
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}
async function command(request: APIRequestContext, action: string, data = {}) {
  const result = await request.post(`${control}/${action}`, { data });
  expect(result.status()).toBe(200);
}

async function editBeforeHydration(page: Page, path: string, edit: string) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const scripts = "**/_next/static/chunks/webpack-*.js*";
  let blocked = false;
  await page.route(scripts, async route => {
    blocked = true;
    await gate;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto(path, { waitUntil: "commit" });
    const summary = page.locator("summary").filter({ hasText: edit });
    await expect(summary).toBeVisible();
    await expect.poll(() => blocked).toBe(true);
    // 先让浏览器完成原生 toggle，确保水合后不能依赖重放这个事件。
    await summary.evaluate(node => {
      node.closest("details")!.addEventListener("toggle", () => performance.mark("issue-edit-open"), { once: true });
    });
    await summary.press("Enter");
    await page.waitForFunction(() => performance.getEntriesByName("issue-edit-open").length > 0);
    await expect(page.getByRole("form", { name: edit, exact: true })).toHaveCount(0);
  } finally {
    release();
  }
  await page.waitForLoadState("load");
}

test("traces a real conflict and restores the repository list after Core restarts", async ({ page, context }) => {
  test.setTimeout(60000);
  await login(page.request, owner!);
  await page.goto("/account/preferences");
  const input = page.locator('input[aria-labelledby="account-email-heading"]');
  await input.fill("reader@example.test");
  const rejected = page.waitForResponse(r => r.url().endsWith("/api/account/email") && r.request().method() === "PATCH");
  await input.press("Enter");
  const id = await trace(page, await rejected, 409);
  await expect(input).toHaveValue("reader@example.test");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy request ID" }).press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(id);
  await command(page.request, "stop-opengit");
  try {
    expect((await page.request.get("/api/live")).status()).toBe(200);
    expect((await page.request.get("/api/ready")).status()).toBe(503);
    await page.goto("/explore");
    await expect(page.getByRole("button", { name: "Try again" }).first()).toBeVisible();
  } finally { await command(page.request, "restart-opengit"); }
  expect((await page.request.get("/api/ready")).status()).toBe(200);
  await page.getByRole("button", { name: "Try again" }).first().press("Enter");
  await expect(page.locator(`a[href="/${repo}"]`).first()).toBeVisible();
});

test("clears protected data and offers a fresh login on session expiry", async ({ page }) => {
  await login(page.request, reader!);
  await page.goto("/notifications");
  await expect(page.locator("[data-notification-id]").first()).toBeVisible();
  await command(page.request, "session-deadline", { login: "reader" });
  await expect.poll(async () => (await page.request.get("/api/account/email")).status(), { timeout: 16000 }).toBe(401);
  const expired = page.waitForResponse(r => r.url().includes("/api/notifications?") && r.url().includes("unread=true"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await trace(page, await expired, 401);
  await expect(page.locator("[data-notification-id]")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in again" }).first()).toBeVisible();
});

for (const [width, height] of [[320,640],[390,844],[1440,900]]) for (const locale of ["en","zh-CN"]) {
  for (const reducedMotion of ["reduce","no-preference"] as const) {
    test(`keyboard ${width}x${height} ${locale} ${reducedMotion}`, { tag: width === 320 && reducedMotion === "reduce" ? ["@i18n"] : [] }, async ({ browser, request }) => {
      test.setTimeout(45000);
      const zh = locale === "zh-CN";
      const options = { baseURL, ignoreHTTPSErrors: true, viewport: { width, height }, locale, reducedMotion };
      const open = async (pass: string) => {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        const paths: string[] = [];
        const errors: string[] = [];
        const route = (url: string) => {
          const pathname = new URL(url).pathname;
          if (["/login", "/", "/account/preferences", "/notifications"].includes(pathname)) return pathname;
          return /^\/[^/]+\/[^/]+\/issues\/\d+$/.test(pathname) ? "/:owner/:repo/issues/:number" : "[other]";
        };
        const issue = (message: string) => errors.push(route(page.url()) + " " +
          (message.match(/React error #\d+/i)?.[0] ?? (/hydrat/i.test(message) ? "hydration" : "pageerror")));
        page.on("framenavigated", frame => { if (frame === page.mainFrame()) paths.push(route(frame.url())); });
        page.on("pageerror", error => issue(error.message));
        page.on("console", message => { if (message.type() === "error" && /hydrat|react error #41[0-9]/i.test(message.text())) issue(message.text()); });
        return { page, async close() {
          await context.close();
          test.info().annotations.push({ type: "navigation", description: JSON.stringify({ pass, width, height, locale, reducedMotion, paths, errors }) });
          expect(errors).toEqual([]);
        } };
      };
      const cold = await open("cold");
      try {
        await cold.page.goto("/login");
        await expect(cold.page.locator("#login-login")).toBeEnabled();
        await expect(cold.page.locator("html")).toHaveAttribute("lang", locale);
        await cold.page.getByRole("tab").last().click();
        const token = cold.page.locator("#personal-token");
        await token.fill(readFileSync(owner!, "utf8").trim());
        await token.press("Enter");
        await expect(cold.page).toHaveURL(/\/$/);
        await expect(cold.page.locator("#repositories")).toBeVisible();
        await cold.page.getByLabel(zh ? "alice 账号" : "alice account", { exact: true }).press("Enter");
        await expect(cold.page.getByRole("menu")).toBeVisible();
      } finally { await cold.close(); }
      const { page, close } = await open("keyboard");
      try {
        await page.goto("/login");
        await expect(page.locator("#login-login")).toBeEnabled();
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(reducedMotion === "reduce");
        const tabs = page.getByRole("tab");
        await tabs.first().press("ArrowRight");
        await expect(tabs.last()).toBeFocused();
        await page.keyboard.press("Home");
        await expect(tabs.first()).toBeFocused();
        await page.keyboard.press("End");
        await page.keyboard.press("Tab");
        const token = page.locator("#personal-token");
        await expect(token).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(tabs.last()).toBeFocused();
        await page.keyboard.press("Tab");
        await fits(page);
        await token.fill(readFileSync(owner!, "utf8").trim());
        await token.press("Enter");
        await expect(page).toHaveURL(/\/$/);
        await expect(page.locator("#repositories")).toBeVisible();
        await page.getByLabel(zh ? "alice 账号" : "alice account", { exact: true }).press("Enter");
        await page.getByRole("menuitem", { name: zh ? "个人设置" : "Personal settings", exact: true }).press("Enter");
        await expect(page).toHaveURL("/account/preferences");
        const trigger = page.getByRole("button", { name: zh ? "编辑公开资料" : "Edit public profile", exact: true });
        await expect(page.locator('input[aria-labelledby="account-email-heading"]')).toBeEnabled();
        await trigger.press("Enter");
        await expect(page.getByRole("dialog")).toBeVisible();
        await fits(page);
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();

        const created = await page.request.post(issues, { headers: { ...await proof(page.request), "idempotency-key": crypto.randomUUID() },
          data: { title: "Keyboard acceptance", body: "Original" } });
        expect(created.status()).toBe(201);
        const issue = (await created.json()).data.item;
        const path = `${issues}/${issue.number}`;
        const issueUrl = `/${repo}/issues/${issue.number}`;
        const edit = zh ? "编辑议题" : "Edit issue";
        if (width === 1440 && zh && reducedMotion === "no-preference") {
          await editBeforeHydration(page, issueUrl, edit);
        } else {
          await page.goto(issueUrl);
          await page.locator("summary").filter({ hasText: edit }).press("Enter");
        }
        const form = page.getByRole("form", { name: edit, exact: true });
        const title = form.getByLabel(zh ? "标题" : "Title", { exact: true });
        await title.fill("Keyboard draft");
        await login(request, owner!);
        const concurrent = await request.patch(path, { headers: await proof(request), data: { version: issue.version, title: "Concurrent version" } });
        expect(concurrent.status()).toBe(200);
        const save = form.getByRole("button", { name: zh ? "保存修改" : "Save changes", exact: true });
        const rejected = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "PATCH");
        await save.press("Enter");
        await trace(page, await rejected, 409);
        await expect(title).toHaveValue("Keyboard draft");
        await fits(page);
        await form.getByRole("button", { name: zh ? "读取当前版本并保留草稿" : "Load current version and keep draft" }).press("Enter");
        await expect(form.getByText("Concurrent version", { exact: true })).toBeVisible();
        await expect(title).toHaveValue("Keyboard draft");
        const name = "keyboard-" + "a".repeat(110) + ".txt";
        const buffer = Buffer.from("Keyboard evidence");
        const chooser = page.waitForEvent("filechooser");
        await form.locator('input[type="file"]').press("Enter");
        await (await chooser).setFiles({ name, mimeType: "text/plain", buffer });
        await expect(form.locator("li").filter({ hasText: name })).toBeVisible();
        await expect(save).toBeEnabled();
        await fits(page);
        await save.press("Enter");
        await expect(page.locator("h1")).toContainText("Keyboard draft");
        const saved = (await (await request.get(path)).json()).data.item;
        expect(saved.version).toBe(String(BigInt(issue.version) + BigInt(2)));
        expect(saved.attachments).toHaveLength(1);
        expect(saved.attachments[0]).toMatchObject({ name, bound: true, sha256: createHash("sha256").update(buffer).digest("hex") });
        expect(await (await request.get(`${issues}/attachments/${saved.attachments[0].id}`)).body()).toEqual(buffer);
        await fits(page);

        await login(page.request, reader!);
        await page.goto("/notifications");
        const inbox = page.getByRole("region", { name: zh ? "收件箱" : "Inbox", exact: true });
        const rows = inbox.locator("[data-notification-id]");
        await expect(rows).toHaveCount(50);
        const ids = () => rows.evaluateAll(items => items.map(item => item.getAttribute("data-notification-id")));
        const first = await ids();
        const cursor = `**/api/notifications?after=${first.at(-1)}&limit=50&unread=false`;
        const requestId = "n".repeat(96);
        await page.route(cursor, route => route.fulfill({ status: 503, headers: { "retry-after": "1", "x-request-id": requestId },
          json: { error: { requestId, retryable: true } } }), { times: 1 });
        await inbox.getByRole("button", { name: zh ? "下一页通知" : "Next notifications" }).press("Enter");
        await expect(inbox.getByText(requestId)).toBeVisible();
        const retry = inbox.getByRole("button", { name: zh ? "重试" : "Try again" });
        await expect(retry).toBeDisabled();
        expect(await ids()).toEqual(first);
        await fits(page);
        await expect(retry).toBeEnabled();
        const next = page.waitForResponse(cursor);
        await retry.press("Enter");
        const expected = (await (await next).json()).data.notifications.map((n: { event: { id: string } }) => n.event.id);
        expect(expected.length).toBeGreaterThan(0);
        await expect.poll(ids).toEqual(expected);
        await fits(page);
      } finally { await close(); }
    });
  }
}
