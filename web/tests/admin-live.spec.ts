/**
 * [INPUT]: 隔离 TLS OpenGit、实例管理员和带邮箱的普通身份、两个私有仓库与受限验收控制端。
 * [OUTPUT]: Admin 菜单、手册搜索脚本与索引延迟加载时的首次点击、健康刷新、审计导航、分页脱敏及旧会话撤权验收。
 * [POS]: 仅完整临时 runner 可启用，不操作已有集群或持久用户。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { readFileSync } from "node:fs";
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
  await expect(page.getByRole("link", { name: "Handbook" })).toHaveCount(0);
}

test.describe("real Admin authorization and data", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!extended, "Run the isolated complete integration runner.");
  test.beforeEach(() => test.skip(test.info().project.name !== "desktop", "Live administration runs once."));
  test.setTimeout(90_000);

  test("requires authentication for Admin APIs and redirects anonymous pages to login", async ({ request, page }) => {
    for (const path of ["/api/admin/health", "/api/admin/audit"]) await failure(await request.get(path), 401, "UNAUTHORIZED");
    await failure(await request.get("/docs/searchindex.js"), 401, "UNAUTHORIZED");
    await page.goto("/account/audit");
    await expect(page).toHaveURL(/\/login$/);
    for (const path of ["/admin/health", "/docs", "/docs/index.html"]) {
      const response = await request.get(path, { maxRedirects: 0 });
      expect([303, 307]).toContain(response.status());
      expect(new URL(response.headers().location, response.url()).pathname).toBe("/login");
    }
  });

  test("hides Admin from ordinary accounts and repository administrators and rejects direct access", async ({ browser }) => {
    await control("grant", { login: "outsider", role: "admin" });
    try {
      for (const token of [tokens.READER_, tokens.WRITER_, tokens.OUTSIDER_]) await asToken(browser, token, async context => {
        for (const path of ["/api/admin/health", "/api/admin/audit", "/docs/index.html", "/docs/cluster.html", "/docs/searchindex.js"]) await failure(await context.request.get(path), 403, "FORBIDDEN");
        const page = await context.newPage();
        expect((await context.request.get("/admin/health")).status()).toBe(404);
        await unavailable(page, "/account/audit");
        await page.goto("/");
        await page.locator("summary[aria-label$=' account']").click();
        await expect(page.getByRole("menuitem", { name: "Admin", exact: true })).toHaveCount(0);
        await expect(page.getByRole("menuitem", { name: "Audit log", exact: true })).toHaveCount(0);
        if (token === tokens.OUTSIDER_) expect((await (await context.request.get(apiRepository)).json()).data.repository.role).toBe("5");
      });
    } finally { await control("grant", { login: "outsider", role: "remove" }); }
  });

  test("opens the protected handbook and searches Chinese chapters", async ({ page }) => {
    await login(page.request);
    const landing = await page.request.get("/docs");
    expect(new URL(landing.url()).pathname).toBe("/docs/index.html");
    expect(landing.headers()["cache-control"]).toContain("no-store");
    await page.goto("/admin/health");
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
      await page.getByRole("link", { name: "Handbook", exact: true }).click({ noWaitAfter: true });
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
        await expect(page.getByText("ADMIN SESSION · LIVE", { exact: true })).toBeVisible();
        const refresh = page.waitForRequest(request => request.isNavigationRequest()
          && request.method() === "GET" && new URL(request.url()).pathname === "/admin/health");
        await page.getByRole("button", { name: "Refresh health data" }).click();
        await refresh;
        await expect(page.getByRole("link", { name: "Open audit log" })).toHaveAttribute("href", "/account/audit");
        await expect(page.getByLabel("Admin demo role")).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.getByLabel("alice account", { exact: true }).click();
        const menu = page.getByRole("menu");
        await expect(menu.getByRole("menuitem", { name: "Personal settings", exact: true })).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: "Audit log", exact: true })).toHaveCount(0);
        await page.keyboard.press("Escape");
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
        for (const path of ["/api/admin/health", "/api/admin/audit", "/docs/index.html", "/docs/cluster.html", "/docs/searchindex.js"]) await failure(await context.request.get(path), 403, "FORBIDDEN");
        expect((await context.request.get("/admin/health")).status()).toBe(404);
        expect((await context.request.get("/api/session")).status()).toBe(200);
        await failure(await context.request.get(`/docs/${index}`), 403, "FORBIDDEN");
        await page.locator('a[href="/account/audit"]').click();
        await expect(page.getByRole("heading", { name: "Resource unavailable" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Audit events", exact: true })).toHaveCount(0);
        await page.goto("/");
        await page.getByLabel("opengit account", { exact: true }).click();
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
});
