/**
 * [INPUT]: 隔离 TLS OpenGit、实例管理员和带邮箱的普通身份、两个私有仓库与受限验收控制端。
 * [OUTPUT]: 登录用户文档与管理员入口、手册搜索脚本与索引延迟加载时的首次点击、管理列表翻页、组织、仓库和项目操作确认、回收站恢复与账号邮箱隔离、跨所有者权限与并发冲突、用户生命周期与操作确认、运维弹窗与服务令牌轮换、对象存储权限、脱敏、HTTPS 试连与切换、部署配置的保存与重启、健康刷新、审计导航、分页脱敏及旧会话撤权验收。
 * [POS]: 仅完整临时 runner 可启用，不操作已有集群或持久用户。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { readFileSync } from "node:fs";
import { checkDeployment } from "./helpers/admin-deployment";
import { checkAdminRepositories } from "./helpers/admin-repositories";
import { checkOperations } from "./helpers/admin-operations";
import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page } from "@playwright/test";

const extended = process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1";
const controlUrl = process.env.OPENGIT_TEST_CONTROL_URL;
const repository = process.env.OPENGIT_TEST_REPO ?? "alice/web-p0";
const apiRepository = `/api/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
const tokens = Object.fromEntries(["", "READER_", "WRITER_", "OUTSIDER_"].map(prefix => {
  const file = process.env[`OPENGIT_TEST_${prefix}TOKEN_FILE`];
  return [prefix || "OWNER_", file ? readFileSync(file, "utf8").trim() : ""];
}));
if (extended && (!controlUrl || !Object.values(tokens).every(Boolean) || process.env.OPENGIT_TEST_AUTH !== "1" || process.env.OPENGIT_TEST_ALLOW_WRITES !== "1")) throw new Error("Admin acceptance requires disposable identities, authentication and the isolated control endpoint.");

type AuditEvent = { id: string; repo: string; actor: string; action: string; number: string; created: string };
type AuditPage = { events: AuditEvent[]; nextCursor: string | null; epoch: string };

async function control(action: string, body: Record<string, unknown> = {}) {
  const response = await fetch(`${controlUrl}/${action}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000),
  });
  expect(response.status, `Disposable control ${action} failed.`).toBe(200);
  return (await response.json()).data as Record<string, unknown>;
}

async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token as string };
}

function noSecrets(value: unknown) {
  const text = JSON.stringify(value);
  for (const token of Object.values(tokens)) if (token) expect(text.includes(token)).toBe(false);
  expect(text).not.toMatch(/og_[0-9a-f]{64}/);
  expect(text).not.toContain("postgres://");
  expect(text).not.toContain("[temporary]");
}

async function login(request: APIRequestContext, token = tokens.OWNER_) {
  const response = await request.post("/api/auth/session", { headers: await proof(request), data: { token } });
  expect(response.status()).toBe(200);
  const body = await response.json();
  noSecrets(body);
  return body.data as { login: string; admin: boolean };
}

async function seedLogin(request: APIRequestContext) {
  const response = await request.post("/api/auth/login", { headers: await proof(request), data: { login: "opengit", password: "opengit" } });
  expect(response.status()).toBe(200);
  expect((await response.json()).data.admin).toBe(true);
}

async function asToken(browser: Browser, token: string, action: (context: BrowserContext) => Promise<void>) {
  const context = await browser.newContext({ locale: "en", baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  try { await login(context.request, token); await action(context); }
  finally { await context.close(); }
}

async function failure(response: APIResponse, status: number, code: string) {
  expect(response.status()).toBe(status);
  const body = await response.json();
  expect(body.error.code).toBe(code);
  expect(body).not.toHaveProperty("data");
  expect(body).not.toHaveProperty("detail");
  expect(response.headers()["cache-control"]).toContain("no-store");
  noSecrets(body);
}

async function audit(request: APIRequestContext, after = "0", limit = "50"): Promise<AuditPage> {
  const response = await request.get(`/api/admin/audit?${new URLSearchParams({ after, limit })}`);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const body = await response.json();
  noSecrets(body);
  return body.data as AuditPage;
}

// 个人设置共用流式加载边界，先发送的页面外壳可能为 200。核验浏览器最终显示的 404 和受保护内容。
async function unavailable(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Resource unavailable" })).toBeVisible();
  await expect(page.locator("article[data-event-id]")).toHaveCount(0);
}

test.describe("real Admin authorization and data", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!extended, "Run the isolated complete integration runner.");
  test.beforeEach(() => test.skip(test.info().project.name !== "desktop", "Live administration runs once."));
  test.setTimeout(90_000);

  test("requires authentication for Admin APIs and redirects anonymous pages to login", async ({ request, page }) => {
    for (const path of ["/api/admin/operations", "/api/admin/health", "/api/admin/audit", "/api/admin/repositories"]) await failure(await request.get(path), 401, "UNAUTHORIZED");
    await failure(await request.get("/docs/searchindex.js"), 401, "UNAUTHORIZED");
    await page.goto("/account/audit");
    await expect(page).toHaveURL(/\/login$/);
    for (const path of ["/admin/operations", "/admin/health", "/docs", "/docs/index.html"]) {
      const response = await request.get(path, { maxRedirects: 0 });
      expect([303, 307]).toContain(response.status());
      expect(new URL(response.headers().location, response.url()).pathname).toBe("/login");
    }
  });

  test("allows ordinary accounts and repository administrators to read documentation but denies Admin", async ({ browser }) => {
    await control("grant", { login: "outsider", role: "admin" });
    try {
      for (const token of [tokens.READER_, tokens.WRITER_, tokens.OUTSIDER_]) await asToken(browser, token, async context => {
        for (const path of ["/api/admin/operations", "/api/admin/health", "/api/admin/audit", "/api/admin/mail", "/api/admin/users", "/api/admin/repositories"]) await failure(await context.request.get(path), 403, "FORBIDDEN");
        const page = await context.newPage();
        expect((await context.request.get("/admin/health")).status()).toBe(404);
        await unavailable(page, "/admin/operations");
        for (const path of ["/api/admin/operations", "/api/admin/service-token"]) {
          await failure(await context.request.post(path, { headers: await proof(context.request), data: {} }), 403, "FORBIDDEN");
        }
        await unavailable(page, "/account/audit");
        await page.goto("/");
        await page.locator("summary[aria-label$=' account']").click();
        await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Stars", "Personal settings", "Documentation"]);
        await page.getByRole("menuitem", { name: "Documentation", exact: true }).click();
        await expect(page).toHaveURL(/\/docs\/index\.html$/);
        await expect(page.locator('[id$="search-toggle"]')).toBeVisible();
        if (token === tokens.OUTSIDER_) expect((await (await context.request.get(apiRepository)).json()).data.repository.role).toBe("5");
      });
    } finally { await control("grant", { login: "outsider", role: "remove" }); }
  });

  test.describe("Chinese account menu", () => {
    test.use({ locale: "zh-CN" });

    test("opens documentation from the account menu and searches Chinese chapters", async ({ page }) => {
      await login(page.request, tokens.READER_);
      const landing = await page.request.get("/docs");
      expect(new URL(landing.url()).pathname).toBe("/docs/index.html");
      expect(landing.headers()["cache-control"]).toContain("no-store");
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
      await page.getByLabel("reader 账号", { exact: true }).click();
      await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["星标仓库", "个人设置", "文档"]);
      // mdBook 0.5 初始化按钮后才按需加载带摘要的 JS 索引，首次点击可能早于搜索脚本。
      const script = Promise.withResolvers<void>();
      const index = Promise.withResolvers<void>();
      let indexRequested = false;
      await page.route("**/docs/searcher*.js", async route => {
        await script.promise;
        await route.continue();
      }, { times: 1 });
      await page.route(/\/docs\/searchindex[-.\w]*\.(?:js|json)$/, async route => {
        indexRequested = true;
        await index.promise;
        await route.continue();
      }, { times: 1 });
      const toggle = page.locator('[id$="search-toggle"]');
      try {
        await page.getByRole("menuitem", { name: "文档", exact: true }).click({ noWaitAfter: true });
        await expect(page).toHaveURL(/\/docs\/index\.html$/);
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-busy", "true");
        script.resolve();
        await expect.poll(() => indexRequested).toBe(true);
      } finally {
        script.resolve();
        index.resolve();
      }
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(toggle).not.toHaveAttribute("aria-busy", "true");
      await expect(page.locator('input[name="searchbar"]')).toBeFocused();
      await page.locator('input[name="searchbar"]').fill("合并队列");
      const result = page.locator('[id$="searchresults"] a').first();
      await expect(result).toHaveAttribute("href", /queue\.html/);
      await result.click();
      await expect(page).toHaveURL(/\/docs\/queue\.html/);
      for (const path of ["missing.html", "SUMMARY.md", "plans%2F..%2Findex.html"]) {
        expect((await page.request.get(`/docs/${path}`)).status()).toBe(404);
      }
    });
  });

  test("projects genuine Stats and GetMonitoring values for the initial administrator", async ({ request }) => {
    await seedLogin(request);
    const before = await control("monitoring");
    const response = await request.get("/api/admin/health");
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const health = (await response.json()).data as Record<string, unknown>;
    const stats = await control("stats");
    const after = await control("monitoring");
    expect(health.ready).toBe(true);
    for (const key of ["version", "database", "users", "repositories", "events"]) expect(health[key]).toBe(String(stats[key]));
    expect(health.schemaVersion).toBe(String(stats.schema_version ?? stats.schemaVersion));
    expect(health.storedBytes).toBe(String(stats.bytes));
    const unsigned = ["schemaVersion", "users", "repositories", "events", "storedBytes", "freeBytes", "requests", "errors", "activeStreams", "uptimeSeconds", "p95LatencyMicros"];
    for (const key of unsigned) expect(health[key], key).toMatch(/^\d+$/);
    const counter = (value: Record<string, unknown>, camel: string, snake: string) => BigInt(String(value[camel] ?? value[snake]));
    expect(BigInt(String(health.requests))).toBeGreaterThanOrEqual(counter(before, "requests", "requests"));
    expect(BigInt(String(health.requests))).toBeLessThanOrEqual(counter(after, "requests", "requests"));
    expect(BigInt(String(health.errors))).toBeGreaterThanOrEqual(counter(before, "errors", "errors"));
    expect(BigInt(String(health.errors))).toBeLessThanOrEqual(counter(after, "errors", "errors"));
    expect(BigInt(String(health.uptimeSeconds))).toBeGreaterThanOrEqual(counter(before, "uptimeSeconds", "uptime_seconds"));
    expect(BigInt(String(health.uptimeSeconds))).toBeLessThanOrEqual(counter(after, "uptimeSeconds", "uptime_seconds"));
    expect(health.sampledAt).not.toBeNull();
    expect(Number.isFinite(Date.parse(String(health.sampledAt)))).toBe(true);
    expect([true, null]).toContain(health.compatible);
    for (const key of ["epoch", "token", "lastVerify", "lastGc", "detail", "path"]) expect(health).not.toHaveProperty(key);
    noSecrets(health);
  });

  test("renders live Admin pages and navigation at desktop, mobile and compact widths", async ({ browser }) => {
    await asToken(browser, tokens.OWNER_, async context => {
      const page = await context.newPage();
      for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
        await page.setViewportSize({ width, height });
        await page.goto("/");
        await page.getByLabel("alice account", { exact: true }).click();
        await page.getByRole("menuitem", { name: "Admin", exact: true }).click();
        await expect(page).toHaveURL(/\/admin\/health$/);
        await expect(page.getByRole("heading", { name: "Health", exact: true })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Admin navigation", exact: true }).getByRole("link", { name: "Health", exact: true })).toHaveAttribute("aria-current", "page");
        await expect(page.locator('nav a[href="/docs/index.html"]')).toHaveCount(0);
        await expect(page.getByText("ADMIN SESSION · LIVE", { exact: true })).toBeVisible();
        const reloaded = page.waitForEvent("load");
        const refresh = page.waitForRequest(request => request.isNavigationRequest()
          && request.method() === "GET" && new URL(request.url()).pathname === "/admin/health");
        await page.getByRole("button", { name: "Refresh health data" }).click();
        await Promise.all([refresh, reloaded]);
        await expect(page.getByRole("link", { name: "Open audit log" })).toHaveAttribute("href", "/account/audit");
        await expect(page.getByLabel("Admin demo role")).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.getByLabel("alice account", { exact: true }).click();
        const menu = page.getByRole("menu");
        await expect(menu.getByRole("menuitem")).toHaveText(["Stars", "Personal settings", "Documentation", "Admin"]);
        await expect(menu.getByRole("menuitem", { name: "Documentation", exact: true })).toBeInViewport({ ratio: 1 });
        await expect(menu.getByRole("menuitem", { name: "Audit log", exact: true })).toHaveCount(0);
        await menu.getByRole("menuitem", { name: "Documentation", exact: true }).press("Escape");
        await expect(menu).toBeHidden();
        await page.getByLabel("alice account", { exact: true }).click();
        await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
        await page.getByRole("link", { name: "Audit log", exact: true }).click();
        await expect(page).toHaveURL(/\/account\/audit$/);
        await expect(page.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: "Audit log", exact: true })).toHaveAttribute("aria-current", "page");
        const auditRegion = page.getByRole("region", { name: "Audit events", exact: true });
        await expect(auditRegion).toBeVisible();
        await expect(page.getByLabel("Admin demo role")).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const firstIds = await auditRegion.locator("article[data-event-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-event-id")));
        expect(firstIds).toHaveLength(50);
        await page.getByRole("link", { name: "Next audit page", exact: true }).click();
        await expect(page).toHaveURL(/\/account\/audit\?after=\d+$/);
        await expect(auditRegion.locator("article[data-event-id]").first()).toBeVisible();
        const secondIds = await auditRegion.locator("article[data-event-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-event-id")));
        expect(secondIds.length).toBeGreaterThan(0);
        expect(secondIds.some(id => firstIds.includes(id))).toBe(false);
        await page.getByRole("link", { name: "First audit page", exact: true }).click();
        await expect(page).toHaveURL(/\/account\/audit$/);
        await expect(auditRegion.locator("article[data-event-id]")).toHaveCount(50);
      }
    });
  });

  test("saves deployment settings and applies pending values only after restart", async ({ page, browser }) => {
    const endpoint = "/api/admin/settings/deployment";
    const storage = "/api/admin/settings/object-storage";
    const request = page.request;
    await failure(await request.get(endpoint), 401, "UNAUTHORIZED");
    await failure(await request.get(storage), 401, "UNAUTHORIZED");
    await asToken(browser, tokens.READER_, async ({ request }) => {
      await failure(await request.get(endpoint), 403, "FORBIDDEN");
      await failure(await request.patch(endpoint, { headers: await proof(request), data: {} }), 403, "FORBIDDEN");
      await failure(await request.get(storage), 403, "FORBIDDEN");
      for (const method of ["POST", "PATCH"]) {
        await failure(await request.fetch(storage, { method, headers: await proof(request), data: {} }), 403, "FORBIDDEN");
      }
    });
    await login(request);
    const headers = await proof(request);
    const response = await request.get(storage);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const { data } = await response.json();
    noSecrets(data);
    expect(Object.keys(data).sort()).toEqual(["bucket", "enabled", "endpoint", "hasCredentials", "pathStyle", "prefix", "region", "remoteAttachments", "revision"]);
    await failure(await request.get(storage + "?extra=1"), 400, "BAD_REQUEST");
    for (const method of ["POST", "PATCH"]) {
      await failure(await request.fetch(storage, { method, headers: { origin: headers.origin }, data: {} }), 403, "CSRF_REQUIRED");
      await failure(await request.fetch(storage, { method, headers, data: { revision: data.revision, enabled: true, extra: 1 } }), 400, "BAD_REQUEST");
    }
    await failure(await request.post(storage, { headers, data: { revision: data.revision, enabled: false } }), 400, "BAD_REQUEST");
    await failure(await request.patch(endpoint, { headers: { origin: headers.origin }, data: {} }), 403, "CSRF_REQUIRED");
    await failure(await request.patch(endpoint, { headers, data: {
      section: "imports", revision: "0", restrictImports: true, importOrigins: ["https://git.example.org/private"],
    } }), 400, "BAD_REQUEST");
    const origin = process.env.OPENGIT_TEST_WEBHOOK_ORIGIN;
    if (!origin || !/^https:\/\/localhost:\d+$/.test(origin)) throw new Error("Disposable TLS receiver required");
    await page.goto("/admin/settings?section=object-storage");
    const form = page.locator("#object-storage-settings");
    const input = (name: string) => form.locator(`[name="${name}"]`);
    await input("enabled").check();
    await input("endpoint").fill(origin);
    await input("bucket").fill("opengit-test");
    const key = crypto.randomUUID();
    const secret = crypto.randomUUID();
    await input("accessKeyId").fill(key);
    await input("secretAccessKey").fill(secret);
    async function submit(method: "POST" | "PATCH") {
      const response = page.waitForResponse(r => r.url().endsWith(storage) && r.request().method() === method);
      await form.locator(method === "POST" ? "#object-storage-test" : "[type=submit]").click();
      expect((await response).status()).toBe(200);
      await expect(input("enabled")).toBeEnabled();
      const text = await (await request.get(storage)).text();
      for (const value of [key, secret]) expect(text.includes(value)).toBe(false);
      return JSON.parse(text).data;
    }
    expect(await submit("POST")).toEqual(data);
    expect(await submit("PATCH")).toMatchObject({ enabled: true, hasCredentials: true, endpoint: origin });
    await expect(input("secretAccessKey")).toHaveValue("");
    await expect(input("accessKeyId")).toHaveValue("");
    await input("enabled").uncheck();
    expect(await submit("PATCH")).toMatchObject({ enabled: false, hasCredentials: true });
    await checkDeployment(page, endpoint, { control, proof, noSecrets });
  });

  test("reads real audit actions with precise ordered cursors and a bounded public projection", async ({ request }) => {
    await login(request);
    const first = await audit(request, "0", "2");
    expect(first.events).toHaveLength(2);
    expect(first.nextCursor).toBe(first.events.at(-1)?.id);
    const second = await audit(request, first.nextCursor!, "2");
    expect(second.events).toHaveLength(2);
    expect(second.epoch).toBe(first.epoch);
    const rows = [...first.events, ...second.events];
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
    for (let index = 0; index < rows.length; index++) {
      expect(Object.keys(rows[index]).sort()).toEqual(["id", "repo", "actor", "action", "number", "created"].sort());
      for (const key of ["id", "number", "created"] as const) expect(rows[index][key]).toMatch(/^\d+$/);
      if (index) expect(BigInt(rows[index].id)).toBeGreaterThan(BigInt(rows[index - 1].id));
    }
    let page = second;
    let cursor = rows.at(-1)!.id;
    for (let index = 0; page.nextCursor !== null && index < 20; index++) {
      page = await audit(request, page.nextCursor, "100");
      cursor = page.events.at(-1)?.id ?? cursor;
    }
    expect(page.nextCursor).toBeNull();
    const resourceResponse = await request.get(apiRepository);
    expect(resourceResponse.status()).toBe(200);
    const repoId = (await resourceResponse.json()).data.repository.id;
    const marker = `Private audit detail must remain hidden ${crypto.randomUUID()}`;
    await control("comment", { login: "writer", body: marker });
    const fresh = await audit(request, cursor, "100");
    expect(fresh.events.some(event => event.action === "comment" && event.actor === "writer" && event.repo === repoId && event.number === "1")).toBe(true);
    expect(JSON.stringify(fresh)).not.toContain(marker);
    for (const event of fresh.events) expect(event).not.toHaveProperty("detail");
    const terminal = await audit(request, "9223372036854775807", "1");
    expect(terminal.events).toEqual([]);
    expect(terminal.nextCursor).toBeNull();
  });

  test("rejects malformed, duplicate and unknown Admin query parameters", async ({ page }) => {
    const request = page.request;
    await login(request);
    for (const query of ["after=-1", "after=abc", "after=1.5", "after=9223372036854775808", "after=1&after=2", "limit=0", "limit=101", "limit=201", "limit=2&limit=3", "role=admin", "token=forbidden"]) {
      await failure(await request.get(`/api/admin/audit?${query}`), 400, "BAD_REQUEST");
    }
    for (const query of ["role=admin", "token=forbidden"]) await failure(await request.get(`/api/admin/health?${query}`), 400, "BAD_REQUEST");
    for (const query of ["after=-1", "after=9223372036854775808", "after=1&after=2"]) await unavailable(page, `/account/audit?${query}`);
  });

  test("rechecks existing administrator sessions after instance privilege revocation and recovery", async ({ browser }) => {
    const context = await browser.newContext({ locale: "en", baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
    try {
      await seedLogin(context.request);
      expect((await context.request.get("/api/admin/health")).status()).toBe(200);
      const page = await context.newPage();
      await page.goto("/admin/health");
      await expect(page.getByRole("heading", { name: "Health", exact: true })).toBeVisible();
      const indexHtml = await context.request.get("/docs/index.html");
      expect(indexHtml.status()).toBe(200);
      const index = (await indexHtml.text()).match(/searchindex[-.\w]*\.js/)?.[0] || "searchindex.js";
      const search = await context.request.get(`/docs/${index}`);
      expect(search.status()).toBe(200);
      expect(search.headers()["cache-control"]).toContain("no-store");
      await control("seed-admin", { admin: false });
      try {
        for (const path of ["/api/admin/health", "/api/admin/audit", "/api/admin/mail", "/api/admin/users", "/api/admin/repositories"]) await failure(await context.request.get(path), 403, "FORBIDDEN");
        expect((await context.request.get("/admin/health")).status()).toBe(404);
        expect((await context.request.get("/api/session")).status()).toBe(200);
        for (const path of ["/docs/index.html", "/docs/cluster.html", `/docs/${index}`]) {
          const chapter = await context.request.get(path, { maxRedirects: 0 });
          expect(chapter.status()).toBe(200);
          expect(chapter.headers()["cache-control"]).toContain("no-store");
        }
        await page.locator('a[href="/account/audit"]').click();
        await expect(page.getByRole("heading", { name: "Resource unavailable" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Audit events", exact: true })).toHaveCount(0);
        await page.goto("/");
        await page.getByLabel("opengit account", { exact: true }).click();
        await expect(page.getByRole("menuitem", { name: "Documentation", exact: true })).toBeVisible();
        await expect(page.getByRole("menuitem", { name: "Admin", exact: true })).toHaveCount(0);
        await page.getByRole("menuitem", { name: "Personal settings", exact: true }).click();
        await expect(page.getByRole("link", { name: "Audit log", exact: true })).toHaveCount(0);
      } finally { await control("seed-admin", { admin: true }); }
      expect((await context.request.get("/api/admin/health")).status()).toBe(200);
      expect((await context.request.get("/api/admin/audit")).status()).toBe(200);
    } finally { await context.close(); }
  });

  test("keeps newly registered accounts outside Admin without client-side role escalation", async ({ page }) => {
    const request = page.request;
    const loginName = `admin-denial-${crypto.randomUUID().slice(0, 12)}`;
    const registered = await request.post("/api/auth/register", {
      headers: await proof(request), data: { login: loginName, email: `${loginName}@example.test`, password: `${crypto.randomUUID()}-private` },
    });
    expect(registered.status()).toBe(201);
    expect((await registered.json()).data.admin).toBe(false);
    for (const path of ["/api/admin/health", "/api/admin/audit"]) {
      await failure(await request.get(path, { headers: { "x-opengit-admin": "true", "x-admin": "true" } }), 403, "FORBIDDEN");
    }
    expect((await request.get("/admin/health?role=admin")).status()).toBe(404);
    await unavailable(page, "/account/audit?role=admin");
  });

  test("restricts cross-owner directory changes to Admin and rejects stale or mismatched confirmations", async ({ request, browser }) => {
    await login(request);
    const headers = await proof(request);
    await asToken(browser, tokens.READER_, async ({ request: reader }) => {
      const ownerHeaders = await proof(reader);
      const owner = "managed-" + crypto.randomUUID().slice(0, 8);
      const created = await reader.post("/api/orgs", { headers: ownerHeaders, data: { name: owner, description: "original" } });
      expect(created.status()).toBe(201);
      const original = (await created.json()).data.organization;
      const orgPath = "/api/admin/organizations/" + owner;
      const projectData = { owner, name: "board", description: "private" };
      const projectCreated = await reader.post("/api/projects", { headers: ownerHeaders, data: projectData });
      expect(projectCreated.status()).toBe(201);
      const { id, version } = (await projectCreated.json()).data.project;
      const projectPath = "/api/admin/projects/" + id;
      const confirmName = owner + "/board";

      await failure(await request.get("/api/orgs/" + owner), 404, "NOT_FOUND");
      await failure(await request.patch("/api/orgs/" + owner, { headers, data: { description: "updated", avatarSeed: "" } }), 403, "FORBIDDEN");
      await failure(await request.get("/api/projects/" + id), 404, "NOT_FOUND");
      for (const path of ["/api/admin/organizations", "/api/admin/projects"]) {
        await failure(await reader.post(path, { headers: ownerHeaders, data: {} }), 403, "FORBIDDEN");
      }
      for (const path of [orgPath, projectPath]) {
        await failure(await reader.patch(path, { headers: ownerHeaders, data: {} }), 403, "FORBIDDEN");
        await failure(await reader.delete(path, { headers: ownerHeaders, data: {} }), 403, "FORBIDDEN");
        await failure(await request.patch(path, { headers: { origin: headers.origin }, data: {} }), 403, "CSRF_REQUIRED");
      }

      const edit = { expected: original, description: "updated" };
      const updated = await request.patch(orgPath, { headers, data: edit });
      expect(updated.status()).toBe(200);
      const expected = (await updated.json()).data.organization;
      expect(expected).toEqual({ ...original, description: "updated" });
      await failure(await request.patch(orgPath, { headers, data: edit }), 409, "CONFLICT");
      await failure(await request.delete(orgPath, { headers, data: { expected, confirmName: "wrong" } }), 400, "BAD_REQUEST");
      const removeOrg = { headers, data: { expected, confirmName: owner } };
      await failure(await request.delete(orgPath, removeOrg), 412, "PRECONDITION_FAILED");

      await failure(await request.patch(projectPath, { headers, data: { version, name: "other", closed: true } }), 400, "BAD_REQUEST");
      const closed = await request.patch(projectPath, { headers, data: { version, closed: true } });
      expect(closed.status()).toBe(200);
      const project = (await closed.json()).data.project;
      expect(project).toMatchObject({ ...projectData, id, closed: true });
      expect(BigInt(project.version)).toBeGreaterThan(BigInt(version));
      expect((await (await reader.get("/api/projects/" + id)).json()).data.project).toMatchObject({ closed: true, version: project.version });
      await failure(await request.get("/api/projects/" + id), 404, "NOT_FOUND");
      await failure(await request.delete(projectPath, { headers, data: { version, confirmName } }), 409, "CONFLICT");
      await failure(await request.delete(projectPath, { headers, data: { version: project.version, confirmName: owner + "/wrong" } }), 400, "BAD_REQUEST");
      expect((await request.delete(projectPath, { headers, data: { version: project.version, confirmName } })).status()).toBe(204);
      await failure(await reader.get("/api/projects/" + id), 404, "NOT_FOUND");
      expect((await request.delete(orgPath, removeOrg)).status()).toBe(204);
      await failure(await request.get(orgPath), 404, "NOT_FOUND");
    });
  });

  test("paginates compact management lists without losing filters", async ({ page }) => {
    const request = page.request;
    await login(request);
    const key = "directory-" + crypto.randomUUID().slice(0, 8);
    for (const suffix of ["a", "b", "c"]) {
      const name = key + "-" + suffix;
      const headers = await proof(request);
      expect((await request.post("/api/orgs", { headers, data: { name, description: key } })).status()).toBe(201);
      expect((await request.post("/api/projects", { headers, data: { owner: "alice", name, description: key } })).status()).toBe(201);
    }
    for (const kind of ["organizations", "projects"]) {
      const filters = kind === "projects" ? "&owner=alice&closed=1" : "";
      await page.goto("/admin/" + kind + "?limit=1&q=" + key + filters);
      const navigation = page.getByRole("navigation", { name: "List pagination" });
      const rows = page.locator("section article");
      for (const suffix of ["a", "b", "c"]) {
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText(key + "-" + suffix);
        expect(new URL(page.url()).searchParams.get("q")).toBe(key);
        if (kind === "projects") {
          expect(new URL(page.url()).searchParams.get("owner")).toBe("alice");
          await expect(page.getByRole("checkbox", { name: "Include closed" })).toBeChecked();
        }
        if (suffix !== "c") await navigation.getByRole("link", { name: "Next page" }).click();
      }
      await expect(navigation.getByRole("button", { name: "Next page" })).toBeDisabled();
      await navigation.getByRole("link", { name: "Previous page" }).click();
      await expect(rows).toContainText(key + "-b");
      await navigation.getByRole("link", { name: "First page" }).click();
      await expect(rows).toContainText(key + "-a");
    }

    await page.goto("/admin/users?limit=1");
    const first = page.getByRole("article").first();
    await expect(first).toBeVisible();
    const name = await first.getAttribute("aria-label");
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(first).not.toHaveAttribute("aria-label", name!);
    await page.getByRole("link", { name: "Previous page" }).click();
    await expect(first).toHaveAttribute("aria-label", name!);
    await page.getByRole("searchbox", { name: "Search by username" }).fill("ALICE");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(first).toContainText("Your account");
    await expect(first.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
    const result = await (await request.get("/api/admin/users?limit=1")).json();
    expect(result.meta.nextAfter).toBe("1");
    expect(result.data.users).toHaveLength(1);
    const last = await (await request.get("/api/admin/users?limit=1&q=alice")).json();
    expect(last.meta.nextAfter).toBeNull();
    expect(Object.keys(last.data.users[0]).sort()).toEqual(["admin", "avatarSeed", "disabled", "display", "email", "login"]);
    expect(last.data.users[0].email).toBe("alice@example.test");
    await expect(first).toContainText(last.data.users[0].email);
  });

  test("manages repositories across owners with confirmations and trash recovery", async ({ page, browser }) => {
    await login(page.request);
    await asToken(browser, tokens.READER_, async ({ request }) => {
      expect((await request.get("/admin/repositories")).status()).toBe(404);
      const headers = await proof(request);
      await failure(await request.post("/api/admin/repositories", { headers, data: {} }), 403, "FORBIDDEN");
      await checkAdminRepositories(page, request, proof);
    });
  });

  test("rejects non-admin, unconfirmed, mixed and self-directed account changes", async ({ request, browser }) => {
    const path = "/api/admin/users";
    await failure(await request.get(path), 401, "UNAUTHORIZED");
    await asToken(browser, tokens.READER_, async context => {
      expect((await context.request.get("/admin/users")).status()).toBe(404);
      await failure(await context.request.get(path), 403, "FORBIDDEN");
      for (const method of ["POST", "PATCH", "DELETE"]) {
        await failure(await context.request.fetch(path, { method, headers: await proof(context.request), data: { login: "reader", admin: true } }), 403, "FORBIDDEN");
      }
    });
    await login(request);
    for (const query of ["after=-1", "after=1&after=2", "limit=201", "limit=0", "q=a&q=b", "role=admin"]) {
      await failure(await request.get(path + "?" + query), 400, "BAD_REQUEST");
    }
    const headers = await proof(request);
    const data = { login: "reader", admin: true };
    await failure(await request.patch(path, { headers: { "x-csrf-token": headers["x-csrf-token"] }, data }), 403, "FORBIDDEN");
    await failure(await request.patch(path, { headers: { origin: headers.origin }, data }), 403, "CSRF_REQUIRED");
    await failure(await request.patch(path, { headers, data: { login: "reader", disabled: true, admin: true } }), 400, "BAD_REQUEST");
    await failure(await request.post(path, { headers, data: { login: "new", email: "invalid", password: "short" } }), 400, "BAD_REQUEST");
    await failure(await request.delete(path, { headers, data: { login: "reader", confirmLogin: "writer" } }), 400, "BAD_REQUEST");
    for (const data of [{ admin: false }, { disabled: true }]) {
      await failure(await request.patch(path, { headers, data: { login: "ALICE", ...data } }), 403, "FORBIDDEN");
    }
    await failure(await request.delete(path, { headers, data: { login: "alice", confirmLogin: "alice" } }), 403, "FORBIDDEN");
  });

  test.describe("Chinese operations", () => {
    test.use({ locale: "zh-CN" });

    test("confirms maintenance, backup, index and service token changes in dialogs", async ({ page }) => {
      await login(page.request);
      await checkOperations(page, repository);
    });
  });

  test.describe("Chinese user management", () => {
    test.use({ locale: "zh-CN", viewport: { width: 320, height: 640 } });

    test("confirms every account change and enforces the resulting login and role", async ({ page, browser }) => {
      await login(page.request);
      const name = "managed-" + crypto.randomUUID().slice(0, 8);
      const email = name + "@example.test";
      const password = crypto.randomUUID();
      const member = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
      const row = page.getByRole("article", { name, exact: true });
      const dialog = page.getByRole("dialog");
      const button = (label: string) => dialog.getByRole("button", { name: label, exact: true });
      const action = (label: string) => row.getByRole("button", { name: label, exact: true }).click();
      const loginMember = async () => member.request.post("/api/auth/login", {
        headers: await proof(member.request), data: { login: name, password },
      });
      const writes: string[] = [];
      page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/admin/users" && request.method() !== "GET") writes.push(request.method());
      });
      async function verifyAccess(admin: boolean) {
        const response = await loginMember();
        expect(response.status()).toBe(200);
        expect((await response.json()).data.admin).toBe(admin);
        expect((await member.request.get("/api/admin/health")).status()).toBe(admin ? 200 : 403);
      }
      async function confirm(label: string) {
        await expect(dialog).toContainText(name);
        const saved = page.waitForResponse(response => new URL(response.url()).pathname === "/api/admin/users");
        await button(label).click();
        const response = await saved;
        expect(response.ok(), label + " HTTP " + response.status()).toBe(true);
        const body = await response.text();
        expect(body.includes(password)).toBe(false);
        noSecrets(body);
        await expect(dialog).toHaveCount(0);
        await expect(page.getByRole("region", { name: "用户管理" })).toHaveAttribute("aria-busy", "false");
      }
      try {
        await page.goto("/admin/users?q=" + name);
        const nav = page.getByRole("navigation", { name: "管理导航" });
        for (const label of ["组织管理", "仓库管理", "项目管理", "用户管理"]) await expect(nav.getByRole("link", { name: label })).toBeVisible();
        await page.getByRole("button", { name: "新增用户" }).click();
        await dialog.getByLabel("用户名", { exact: true }).fill(name);
        await dialog.getByLabel("账号邮箱").fill(email);
        await dialog.getByLabel("初始密码").fill(password);
        await button("下一步").click();
        await expect(dialog).toContainText(email);
        await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
        await button("返回修改").click();
        expect(writes).toEqual([]);
        await button("下一步").click();
        await confirm("确认新增");
        await expect(row).toContainText("普通用户");
        await expect(row).toContainText(email);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await verifyAccess(false);
        for (const [role, label] of [["实例管理员", "确认授予管理员权限"], ["普通用户", "确认撤销管理员权限"]]) {
          await action("分配角色");
          await expect(button("下一步")).toBeDisabled();
          await dialog.getByRole("combobox").click();
          await dialog.getByRole("option", { name: role, exact: true }).click();
          await button("下一步").click();
          await expect(dialog).toContainText(role);
          expect((await member.request.get("/api/session")).status()).toBe(200);
          await confirm(label);
          await expect(row).toContainText(role);
          expect((await member.request.get("/api/session")).status()).toBe(401);
          await verifyAccess(role === "实例管理员");
        }
        await action("禁用");
        await button("取消").click();
        await expect(dialog).toHaveCount(0);
        expect(writes).toEqual(["POST", "PATCH", "PATCH"]);
        expect((await member.request.get("/api/session")).status()).toBe(200);
        await action("禁用");
        await confirm("确认禁用");
        await expect(row).toContainText("已禁用");
        expect((await member.request.get("/api/session")).status()).toBe(401);
        expect((await loginMember()).ok()).toBe(false);
        await action("启用");
        await confirm("确认启用");
        await expect(row).toContainText("正常");
        await verifyAccess(false);
        await action("删除");
        await dialog.getByRole("textbox").fill("wrong");
        await expect(button("确认删除")).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await action("删除");
        await dialog.getByRole("textbox").fill(name);
        await confirm("确认删除");
        await expect(row).toHaveCount(0);
        await expect(page.getByText("没有匹配的用户。")).toBeVisible();
        expect((await member.request.get("/api/session")).status()).toBe(401);
        expect((await loginMember()).ok()).toBe(false);
        expect(writes).toEqual(["POST", "PATCH", "PATCH", "PATCH", "PATCH", "DELETE"]);
      } finally { await member.close(); }
    });
  });

  test.describe("Chinese organization and project management", () => {
    test.use({ locale: "zh-CN", viewport: { width: 320, height: 640 } });

    test("confirms directory changes and protects organizations with closed projects", async ({ page }) => {
      await login(page.request);
      const key = "admin-" + crypto.randomUUID().slice(0, 8);
      const org = key + "-renamed";
      const fullName = org + "/plan";
      const dialog = page.getByRole("dialog");
      const button = (name: string) => dialog.getByRole("button", { name, exact: true });
      const row = (name: string) => page.getByRole("article", { name, exact: true });
      const action = (name: string) => page.getByRole("button", { name, exact: true }).click();
      const writes: string[] = [];
      page.on("request", request => {
        if (/^\/api\/admin\/(organizations|projects)/.test(new URL(request.url()).pathname) && request.method() !== "GET") {
          writes.push(request.method());
        }
      });
      async function confirm(label: string, status: number) {
        expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        const saved = page.waitForResponse(response => new URL(response.url()).pathname.startsWith("/api/admin/")
          && response.request().method() !== "GET");
        await button(label).click();
        expect((await saved).status(), label).toBe(status);
        if (status < 300) await expect(dialog).toHaveCount(0);
      }
      async function remove(name: string, status = 204) {
        await action("删除");
        await dialog.getByRole("textbox").fill("wrong");
        await expect(button("确认删除")).toBeDisabled();
        await dialog.getByRole("textbox").fill(name);
        await confirm("确认删除", status);
      }
      await page.goto("/admin/organizations?q=" + key);
      await action("新增组织");
      await dialog.getByLabel("组织名称").fill(key);
      await dialog.getByLabel("简介").fill("原始简介");
      await button("下一步").click();
      await expect(dialog).toContainText(key);
      await button("返回修改").click();
      await expect(dialog.getByLabel("简介")).toHaveValue("原始简介");
      await button("下一步").click();
      expect(writes).toEqual([]);
      await confirm("确认新增", 201);
      await expect(row(key)).toContainText("原始简介");
      await row(key).getByRole("link", { name: key }).click();
      // 列表和详情都有「编辑」。客户端切换页面后再打开详情弹窗。
      await expect(page.getByRole("heading", { level: 1, name: key, exact: true })).toBeVisible();
      await action("编辑");
      await expect(button("下一步")).toBeDisabled();
      await dialog.getByLabel("组织名称").fill(org);
      await dialog.getByLabel("简介").fill("新的组织简介");
      await button("下一步").click();
      await expect(dialog).toContainText("原始简介");
      await expect(dialog).toContainText("新的组织简介");
      await confirm("确认保存", 200);
      await expect(page).toHaveURL("/admin/organizations/" + org);
      await expect(page.getByRole("heading", { name: org, exact: true })).toBeVisible();
      await expect(page.getByText("新的组织简介", { exact: true })).toBeVisible();
      await page.getByRole("link", { name: "管理组织项目" }).click();
      await expect(page.getByRole("checkbox", { name: "包含已关闭" })).toBeChecked();
      await action("新增项目");
      await expect(dialog.getByLabel("所有者（用户名或组织名）")).toHaveValue(org);
      await dialog.getByLabel("项目名称").fill("board");
      await dialog.getByLabel("简介").fill("项目简介");
      await button("下一步").click();
      await expect(dialog).toContainText(org + "/board");
      await confirm("确认新增", 201);
      await expect(row(org + "/board")).toContainText("项目简介");
      await action("编辑");
      await dialog.getByLabel("项目名称").fill("plan");
      await dialog.getByLabel("简介").fill("");
      await button("下一步").click();
      await expect(dialog).toContainText("暂无简介");
      await confirm("确认保存", 200);
      await expect(row(fullName)).toContainText("暂无描述");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await action("关闭");
      await button("取消").click();
      await expect(dialog).toHaveCount(0);
      expect(writes).toEqual(["POST", "PATCH", "POST", "PATCH"]);
      await action("关闭");
      await confirm("确认关闭", 200);
      await expect(row(fullName)).toContainText("已关闭");
      await page.goto("/admin/organizations?q=" + key);
      await expect(row(org)).toBeVisible();
      await remove(org, 412);
      await expect(dialog.getByRole("alert")).toContainText("已关闭的项目");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.goto("/admin/projects?owner=" + org);
      await expect(row(fullName)).toHaveCount(0);
      await page.getByRole("checkbox", { name: "包含已关闭" }).check();
      await page.getByRole("search").getByRole("button").click();
      await expect(row(fullName)).toContainText("已关闭");
      await action("重新打开");
      await confirm("确认重新打开", 200);
      await expect(row(fullName)).toContainText("开放");
      await remove(fullName);
      await expect(row(fullName)).toHaveCount(0);
      await page.goto("/admin/organizations?q=" + key);
      await expect(row(org)).toBeVisible();
      await remove(org);
      await expect(page.getByText("没有匹配的组织。")).toBeVisible();
      expect(writes).toEqual(["POST", "PATCH", "POST", "PATCH", "PATCH", "DELETE", "PATCH", "DELETE", "DELETE"]);
    });
  });
});
