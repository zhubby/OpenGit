/**
 * [INPUT]: 隔离 TLS OpenGit、持久化 Web 会话、多用户令牌和临时故障控制端。
 * [OUTPUT]: 仓库短路由的导航同步状态、跨仓与跨会话并发、共享订阅、后台释放、真实 SSE 代次恢复、单会话 64 条独立订阅、管理员动态限额、磁盘预留恢复、维护、注册、SMTP 设置弹窗和部署配置分区及满额轮询与恢复、绝对到期、大 ID、撤权和资源释放验收。
 * [POS]: 扩展 live 套件，在一次性实例中验证限流和注册方式下拉菜单的键盘操作、保存与回读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { awaitEvent, openStream, stopStream, streamState } from "./helpers/sse-live";

const extended = process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1";
const issueNumber = process.env.OPENGIT_TEST_ISSUE_NUMBER ?? "1";
const repository = process.env.OPENGIT_TEST_REPO ?? "alice/web-p0";
const secondRepository = process.env.OPENGIT_TEST_SECOND_REPO ?? "alice/web-other";
const api = `/api/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
const secondApi = `/api/repos/${secondRepository.split("/").map(encodeURIComponent).join("/")}`;
const controlUrl = process.env.OPENGIT_TEST_CONTROL_URL;
const token = (name: string) => {
  const file = process.env[`OPENGIT_TEST_${name}_TOKEN_FILE`];
  return file ? readFileSync(file, "utf8").trim() : "";
};
const readerToken = token("READER");
const writerToken = token("WRITER");
if (extended && (!controlUrl || !readerToken || !writerToken || process.env.OPENGIT_TEST_ALLOW_WRITES !== "1")) throw new Error("Extended SSE acceptance requires disposable multi-user fixtures and a private control endpoint.");

type Snapshot = { epoch: string; after: string; ids: string[]; pages: number };
async function control(action: string, body: Record<string, unknown> = {}) {
  const response = await fetch(`${controlUrl}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  expect(response.status, `Disposable control ${action} failed.`).toBe(200);
  return response.json();
}
async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { "x-csrf-token": (await response.json()).data.token as string, origin: new URL(response.url()).origin };
}
async function session(browser: Browser, value = readerToken): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ locale: "en", baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  const response = await context.request.post("/api/auth/session", { data: { token: value }, headers: await proof(context.request) });
  expect(response.status()).toBe(200);
  const page = await context.newPage();
  await page.goto("/notifications");
  return { context, page };
}
async function snapshot(request: APIRequestContext, repositoryApi = api): Promise<Snapshot> {
  let after = "0";
  let epoch = "";
  const ids: string[] = [];
  let pages = 0;
  while (true) {
    const query = new URLSearchParams({ limit: "200", ...(epoch ? { after, epoch } : {}) });
    const response = await request.get(`${repositoryApi}/events/history?${query}`);
    expect(response.status(), await response.text()).toBe(200);
    const body = await response.json();
    pages += 1;
    epoch = body.meta.epoch;
    const events: Array<{ id: string }> = body.data.events;
    ids.push(...events.map(event => event.id));
    if (body.meta.nextAfter) after = body.meta.nextAfter;
    if (events.length < 200) break;
  }
  return { epoch, after, ids, pages };
}
async function resync(response: APIResponse) {
  expect(response.status()).toBe(409);
  const body = await response.json() as { error: { resyncRequired: boolean } };
  expect(body.error.resyncRequired).toBe(true);
}

test.describe("real SSE recovery", () => {
  test.skip(!extended, "Run the isolated extended acceptance runner.");
  test.beforeEach(() => test.skip(test.info().project.name !== "desktop", "Live acceptance runs once."));
  test.setTimeout(90_000);

  test("replays from the client-confirmed event after a real proxy disconnect", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await control("comment", { body: `SSE confirmed ${crypto.randomUUID()}` });
      const confirmed = await awaitEvent(page, initial.after);
      await control("comment", { body: `SSE unconfirmed ${crypto.randomUUID()}` });
      const unconfirmed = await awaitEvent(page, confirmed.id!);
      await control("disconnect-streams");
      await expect.poll(async () => (await streamState(page)).ended).toBe(true);
      await control("comment", { body: `SSE while disconnected ${crypto.randomUUID()}` });
      const expected = await snapshot(context.request);
      const wanted = expected.ids.filter(id => BigInt(id) > BigInt(confirmed.id!));
      expect(wanted).toContain(unconfirmed.id);
      await expect.poll(async () => (await openStream(page, api, initial.epoch, confirmed.id!)).status, { timeout: 10_000 }).toBe(200);
      await expect.poll(async () => (await streamState(page)).frames.filter(frame => frame.name === "opengit.event").map(frame => frame.id), { timeout: 12_000 }).toEqual(wanted);
      const replayed = (await streamState(page)).frames.filter(frame => frame.name === "opengit.event").map(frame => frame.id);
      expect(replayed).not.toContain(confirmed.id);
      expect(new Set(replayed).size).toBe(replayed.length);
      await stopStream(page);
    } finally { await context.close(); }
  });

  test("retains the session and its issued cursor across a Web process restart", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      await openStream(page, api, initial.epoch, initial.after);
      await control("restart-web");
      await expect.poll(async () => (await streamState(page)).ended).toBe(true);
      expect((await context.request.get("/api/session")).status()).toBe(200);
      await control("comment", { body: `After Web restart ${crypto.randomUUID()}` });
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await awaitEvent(page, initial.after);
      await stopStream(page);
    } finally { await context.close(); }
  });

  test("recovers the stream from the confirmed cursor after OpenGit restarts", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      await openStream(page, api, initial.epoch, initial.after);
      await control("restart-opengit");
      await expect.poll(async () => (await streamState(page)).ended).toBe(true);
      expect((await streamState(page)).frames.some(frame => frame.name === "live_unavailable")).toBe(true);
      await control("comment", { body: `After OpenGit restart ${crypto.randomUUID()}` });
      await expect.poll(async () => (await context.request.get(api)).status(), { timeout: 15_000 }).toBe(200);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await awaitEvent(page, initial.after);
      await stopStream(page);
    } finally { await context.close(); }
  });

  test("paginates more than 200 real events without gaps or duplicated IDs", async ({ browser }) => {
    const { context } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      const added = Math.max(0, 205 - initial.ids.length);
      for (let index = 0; index < added; index++) await control("comment", { body: `SSE pagination ${index} ${crypto.randomUUID()}` });
      const complete = await snapshot(context.request);
      expect(complete.pages).toBeGreaterThan(1);
      expect(complete.ids).toHaveLength(initial.ids.length + added);
      expect(new Set(complete.ids).size).toBe(complete.ids.length);
      expect(complete.ids.every((id, index) => index === 0 || BigInt(id) > BigInt(complete.ids[index - 1]))).toBe(true);
      expect(complete.ids.slice(0, initial.ids.length)).toEqual(initial.ids);
    } finally { await context.close(); }
  });

  test("rejects another session, repository, forged epoch and ahead cursor", async ({ browser }) => {
    const first = await session(browser);
    const second = await session(browser);
    const writer = await session(browser, writerToken);
    try {
      const initial = await snapshot(first.context.request);
      const query = new URLSearchParams({ epoch: initial.epoch, after: initial.after });
      await resync(await second.context.request.get(`${api}/events/history?${query}`));
      await resync(await writer.context.request.get(`${api}/events/history?${query}`));
      await resync(await first.context.request.get(`${secondApi}/events/history?${query}`));
      await resync(await first.context.request.get(`${api}/events/history?${new URLSearchParams({ epoch: "forged-epoch", after: initial.after })}`));
      await resync(await first.context.request.get(`${api}/events/history?${new URLSearchParams({ epoch: initial.epoch, after: (BigInt(initial.after) + BigInt(1)).toString() })}`));
      expect((await openStream(second.page, api, initial.epoch, initial.after)).status).toBe(409);
      expect((await openStream(writer.page, api, initial.epoch, initial.after)).status).toBe(409);
      await resync(await first.context.request.get(`${api}/events/history?${new URLSearchParams({ epoch: initial.epoch, after: "9007199254740993" })}`));
      expect((await openStream(first.page, api, initial.epoch, "9007199254740993")).status).toBe(409);
      expect((await openStream(first.page, secondApi, initial.epoch, initial.after)).status).toBe(409);
      expect((await openStream(first.page, api, "forged-epoch", initial.after)).status).toBe(409);
      expect((await openStream(first.page, api, initial.epoch, (BigInt(initial.after) + BigInt(1)).toString())).status).toBe(409);
    } finally { await first.context.close(); await second.context.close(); await writer.context.close(); }
  });

  for (const action of ["delete", "expire"]) test(`requires a fresh snapshot after the persisted cursor is ${action === "delete" ? "lost" : "expired"}`, async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      await control("cursor", { action, login: "reader", repo: repository });
      await resync(await context.request.get(`${api}/events/history?${new URLSearchParams({ epoch: initial.epoch, after: initial.after })}`));
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(409);
      const fresh = await snapshot(context.request);
      expect(fresh.ids).toEqual(initial.ids);
      expect((await openStream(page, api, fresh.epoch, fresh.after)).status).toBe(200);
      await control("comment", { body: `After cursor ${action} ${crypto.randomUUID()}` });
      await awaitEvent(page, fresh.after);
      await stopStream(page);
    } finally { await context.close(); }
  });

  test("requires a fresh snapshot after a real OpenGit epoch rotation", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await control("rotate-epoch");
      await expect.poll(async () => (await streamState(page)).ended, { timeout: 15_000 }).toBe(true);
      expect((await streamState(page)).frames.some(frame => ["resync_required", "live_unavailable"].includes(frame.name))).toBe(true);
      await resync(await context.request.get(`${api}/events/history?${new URLSearchParams({ epoch: initial.epoch, after: initial.after })}`));
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(409);
      const fresh = await snapshot(context.request);
      expect(fresh.epoch).not.toBe(initial.epoch);
      expect(fresh.ids).toEqual(initial.ids);
      expect((await openStream(page, api, fresh.epoch, fresh.after)).status).toBe(200);
      await control("comment", { body: `After epoch rotation ${crypto.randomUUID()}` });
      await awaitEvent(page, fresh.after);
      await stopStream(page);
    } finally { await context.close(); }
  });

  test("stops a revoked repository stream and preserves access to another repository", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      const other = await snapshot(context.request, secondApi);
      await openStream(page, api, initial.epoch, initial.after);
      await control("grant", { login: "reader", role: "remove" });
      await expect.poll(async () => (await streamState(page)).ended, { timeout: 12_000 }).toBe(true);
      expect((await streamState(page)).frames.some(frame => frame.name === "access_revoked")).toBe(true);
      expect([403, 404]).toContain((await context.request.get(api)).status());
      expect([403, 404]).toContain((await openStream(page, api, initial.epoch, initial.after)).status);
      expect((await context.request.get("/api/session")).status()).toBe(200);
      expect((await context.request.get(secondApi)).status()).toBe(200);
      await control("grant", { login: "reader", role: "read" });
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(409);
      expect((await openStream(page, secondApi, other.epoch, other.after)).status).toBe(200);
      await stopStream(page);
    } finally { await control("grant", { login: "reader", role: "read" }); await context.close(); }
  });

  test("shares one live connection across repository pages and refreshes an Issue after a new event", async ({ browser }) => {
    const { context, page } = await session(browser);
    let connections = 0;
    page.on("request", request => { if (new URL(request.url()).pathname === `${api}/events`) connections += 1; });
    try {
      await page.goto(`/${repository}`);
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
      await expect(page.getByRole("status", { name: "Repository live status" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /All repositories/ })).toHaveCount(0);
      const started = connections;
      expect(started).toBe(1);
      await page.getByRole("link", { name: "Code", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Repository ref" })).toBeVisible();
      await page.getByRole("navigation", { name: "Repository navigation" }).getByRole("link", { name: /^Issues/ }).click();
      await page.getByRole("region", { name: "Repository issues" }).locator(`a[href="/${repository}/issues/${issueNumber}"]`).click();
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
      expect(connections).toBe(started);
      const comment = `Automatic Issue refresh ${crypto.randomUUID()}`;
      await control("comment", { body: comment });
      await expect(page.getByText(comment, { exact: true })).toBeVisible({ timeout: 12_000 });
    } finally { await context.close(); }
  });

  test("automatically reconnects after proxy failure and snapshots again when its cursor is lost", async ({ browser }) => {
    const { context, page } = await session(browser);
    let resyncs = 0;
    page.on("response", response => { if (new URL(response.url()).pathname === `${api}/events` && response.status() === 409) resyncs += 1; });
    try {
      await page.goto(`/${repository}`);
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
      const initial = await snapshot(context.request);
      await control("disconnect-streams");
      await control("comment", { body: `Automatic reconnect ${crypto.randomUUID()}` });
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE", { timeout: 12_000 });
      const expected = await snapshot(context.request);
      const newId = expected.ids.find(id => BigInt(id) > BigInt(initial.after))!;
      await expect(page.locator(`[data-event-ids~="${newId}"]`)).toHaveCount(1);
      await control("cursor", { action: "delete", login: "reader", repo: repository });
      await control("disconnect-streams");
      await expect.poll(() => resyncs, { timeout: 12_000 }).toBeGreaterThan(0);
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE", { timeout: 12_000 });
      await expect(page.locator(`[data-event-ids~="${newId}"]`)).toHaveCount(1);
      const ids = (await page.locator("nav[data-event-ids]").getAttribute("data-event-ids"))!.split(" ");
      expect(ids.length).toBeLessThanOrEqual(200);
      expect(new Set(ids).size).toBe(ids.length);
    } finally { await context.close(); }
  });

  test("removes a revoked repository from the browser and retains the other repository session", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      await page.goto(`/${repository}`);
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
      await control("grant", { login: "reader", role: "remove" });
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveCount(0, { timeout: 12_000 });
      expect((await context.request.get("/api/session")).status()).toBe(200);
      await page.goto(`/${secondRepository}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(secondRepository);
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
    } finally { await control("grant", { login: "reader", role: "read" }); await context.close(); }
  });

  test("honors a 503 retry deadline on visibility and reconnects without losing the current page", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const attempts: number[] = [];
      const stream = `${api}/events`;
      page.on("request", request => { if (new URL(request.url()).pathname === stream) attempts.push(Date.now()); });
      await page.route(`**${stream}?*`, route => route.fulfill({
        status: 503, headers: { "retry-after": "3" }, json: { error: { retryable: true } },
      }), { times: 1 });
      await page.goto(`/${repository}?view=recovery`);
      const reconnect = page.getByRole("button", { name: "Reconnect now" });
      await expect(reconnect).toBeDisabled();
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE", { timeout: 12_000 });
      expect(attempts.length).toBeGreaterThanOrEqual(2);
      expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(3000);
      await expect(reconnect).toHaveCount(0);
      expect(new URL(page.url()).searchParams.get("view")).toBe("recovery");
    } finally { await context.close(); }
  });

  test("keeps two repositories live and shares only aligned readers within a session", async ({ browser }) => {
    const { context, page } = await session(browser);
    const otherDevice = await session(browser);
    const streams = async () => Number((await control("stats")).data.active_streams);
    try {
      const initial = await snapshot(context.request);
      const second = await context.newPage();
      const duplicate = await context.newPage();
      for (const [tab, repo] of [[page, repository], [second, secondRepository], [duplicate, repository], [otherDevice.page, repository]] as const) {
        await tab.goto(`/${repo}`);
        await expect(tab.locator("nav[data-stream-status]")).toHaveAttribute("data-stream-status", "LIVE");
        await expect(tab.getByRole("button", { name: "Reconnect now" })).toHaveCount(0);
      }
      await expect.poll(streams).toBe(3);
      await control("comment", { body: `Shared event ${crypto.randomUUID()}` });
      const latest = (await snapshot(context.request)).after;
      for (const tab of [page, duplicate, otherDevice.page]) {
        await expect(tab.locator(`[data-event-ids~="${latest}"]`)).toHaveCount(1);
      }
      await expect(second.locator(`[data-event-ids~="${latest}"]`)).toHaveCount(0);
      await duplicate.close();
      // 落后一个事件的同会话读者必须先得到重播，不能直接加入已推进的订阅。
      const replay = await context.newPage();
      await replay.goto("/notifications");
      expect((await openStream(replay, api, initial.epoch, initial.after)).status).toBe(200);
      expect((await awaitEvent(replay, initial.after)).id).toBe(latest);
      await stopStream(replay);
      await expect.poll(streams).toBe(3);
      await context.close();
      await expect.poll(streams).toBe(1);
      await control("comment", { body: `Still connected ${crypto.randomUUID()}` });
      const next = (await snapshot(otherDevice.context.request)).after;
      await expect(otherDevice.page.locator(`[data-event-ids~="${next}"]`)).toHaveCount(1);
    } finally { await context.close(); await otherDevice.context.close(); }
  });

  test("releases hidden tabs and catches up from the confirmed cursor on return", async ({ browser }) => {
    const { context, page } = await session(browser);
    const streams = async () => Number((await control("stats")).data.active_streams);
    const history: Array<string | null> = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === `${api}/events/history`) history.push(url.searchParams.get("after"));
    });
    // 无头 Chromium 中所有标签均可见，只切换可见性输入，流与补读使用真实后端。
    const visibility = (state: DocumentVisibilityState) => page.evaluate(value => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
    try {
      await page.goto(`/${repository}/issues/${issueNumber}`);
      const navigation = page.locator("nav[data-stream-status]");
      await expect(navigation).toHaveAttribute("data-stream-status", "LIVE");
      await expect.poll(streams).toBe(1);
      const confirmed = (await snapshot(context.request)).after;
      await visibility("hidden");
      await expect(navigation).toHaveAttribute("data-stream-status", "PAUSED");
      await expect.poll(streams).toBe(0);
      const comment = `Catch up after pause ${crypto.randomUUID()}`;
      await control("comment", { body: comment });
      const index = history.length;
      await visibility("visible");
      await expect(navigation).toHaveAttribute("data-stream-status", "LIVE");
      expect(history[index]).toBe(confirmed);
      await expect(page.getByText(comment, { exact: true })).toBeVisible({ timeout: 12_000 });
      await expect.poll(streams).toBe(1);
    } finally { await context.close(); }
  });

  test("applies Admin system settings to new readers while existing streams keep delivering", async ({ browser }) => {
    const admin = await browser.newContext({ locale: "en", baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
    const endpoint = "/api/admin/settings";
    const request = admin.request;
    const registration = endpoint + "/registration";
    const read = async () => {
      const response = await request.get(endpoint);
      expect(response.status()).toBe(200);
      return (await response.json()).data;
    };
    const reader = await session(browser);
    const other = await session(browser, writerToken);
    try {
      expect((await request.get(endpoint)).status()).toBe(401);
      expect((await request.get(registration)).status()).toBe(401);
      expect((await reader.context.request.get(registration)).status()).toBe(403);
      expect((await reader.context.request.patch(registration, { headers: await proof(reader.context.request), data: {} })).status()).toBe(403);
      expect((await reader.context.request.get(endpoint)).status()).toBe(403);
      expect((await reader.context.request.patch(endpoint, { headers: await proof(reader.context.request), data: {} })).status()).toBe(403);
      const login = await request.post("/api/auth/login", { headers: await proof(request), data: { login: "opengit", password: "opengit" } });
      expect(login.status()).toBe(200);
      const initial = await read();
      expect(initial).toMatchObject({ totalTransfers: 96, webReaders: 256, retrySeconds: 15 });
      const headers = await proof(request);
      const patch = async (data: unknown) => request.patch(endpoint, { headers: await proof(request), data });
      expect((await request.patch(endpoint, { headers: { origin: headers.origin }, data: initial })).status()).toBe(403);
      for (const invalid of [{ retrySeconds: 0 }, { webReaders: 1.5 }, { requestsPerMinute: 1 }, { extra: true }]) {
        expect((await patch({ ...initial, ...invalid })).status()).toBe(400);
      }
      const page = await admin.newPage();
      await page.goto("/admin/health");
      await page.getByRole("link", { name: "System settings", exact: true }).click();
      const form = page.locator("#system-settings");
      const field = (name: string) => form.locator('input[name="' + name + '"]');
      const save = async () => {
        const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === "PATCH");
        await form.getByRole("button", { name: "Save changes" }).click();
        const result = await response;
        expect(result.status()).toBe(200);
        const saved = (await result.json()).data;
        await expect(form.getByRole("status")).toHaveText("Revision " + saved.revision);
        return saved;
      };
      await expect(field("webReaders")).toBeEnabled();
      const cursor = await snapshot(reader.context.request);
      expect((await openStream(reader.page, api, cursor.epoch, cursor.after)).status).toBe(200);
      try {
        await field("webReaders").fill("1");
        await field("retrySeconds").fill("2");
        await field("totalTransfers").fill("128");
        await field("verifyIntervalSeconds").fill("3600");
        await field("gcIntervalSeconds").fill("86400");
        await field("refRetentionDays").fill("45");
        await field("minFreeBytes").fill("83886080");
        const changed = await save();
        expect(changed).toMatchObject({ verifyIntervalSeconds: 3600, gcIntervalSeconds: 86400, refRetentionDays: 45, minFreeBytes: 83886080 });
        expect(changed).toMatchObject({ webReaders: 1, totalTransfers: 128, retrySeconds: 2 });
        expect((await patch(initial)).status()).toBe(409);
        await page.reload();
        await expect(field("totalTransfers")).toHaveValue("128");
        await expect(field("minFreeBytes")).toHaveValue("83886080");
        await expect(field("refRetentionDays")).toHaveValue("45");
        await control("comment", { body: "After lower limit " + crypto.randomUUID() });
        await awaitEvent(reader.page, cursor.after);
        const attempts: number[] = [];
        other.page.on("request", r => { if (new URL(r.url()).pathname === api + "/events") attempts.push(Date.now()); });
        const full = other.page.waitForResponse(r => new URL(r.url()).pathname === api + "/events" && r.status() === 429);
        await other.page.goto("/" + repository);
        expect((await full).headers()).toMatchObject({ "retry-after": "2", "x-opengit-stream-limit": "capacity" });
        const nav = other.page.locator("nav[data-stream-status]");
        await expect(nav).toHaveAttribute("data-stream-status", "POLLING");
        await form.getByRole("button", { name: "Restore defaults" }).click();
        expect(await read()).toEqual(changed);
        for (const key of ["verifyIntervalSeconds", "gcIntervalSeconds", "refRetentionDays", "minFreeBytes", "requestsPerMinute"]) {
          await field(key).fill(String(initial[key]));
        }
        const restored = await save();
        expect(restored).toEqual({ ...initial, revision: restored.revision });
        await expect(nav).toHaveAttribute("data-stream-status", "LIVE", { timeout: 10_000 });
        expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(2000);
        expect((await streamState(reader.page)).ended).toBe(false);
      } finally {
        const current = await read();
        if (current.webReaders !== initial.webReaders) {
          expect((await patch({ ...initial, revision: current.revision })).status()).toBe(200);
        }
      }
      // 过高的预留会阻止普通写入，管理员仍应能重新登录、加载页面和恢复预留值。
      try {
        await field("minFreeBytes").fill(String(Number.MAX_SAFE_INTEGER));
        await save();
        await admin.clearCookies();
        const relogin = await request.post("/api/auth/login", {
          headers: await proof(request), data: { login: "opengit", password: "opengit" },
        });
        expect(relogin.status()).toBe(200);
        await page.reload();
        await expect(field("minFreeBytes")).toHaveValue(String(Number.MAX_SAFE_INTEGER));
        await field("minFreeBytes").fill(String(initial.minFreeBytes));
        expect((await save()).minFreeBytes).toBe(initial.minFreeBytes);
      } finally {
        const current = await read();
        if (current.minFreeBytes !== initial.minFreeBytes) {
          expect((await patch({ ...initial, revision: current.revision })).status()).toBe(200);
        }
      }
      const sections = page.getByRole("navigation", { name: "System settings sections" });
      await sections.getByRole("link", { name: "Registration" }).click();
      const policyForm = page.locator("#registration-settings");
      const mode = policyForm.getByRole("combobox", { name: "Registration mode" });
      await expect(mode).toBeEnabled();
      const readPolicy = async () => (await (await request.get(registration)).json()).data;
      const before = await readPolicy();
      const updatePolicy = async (data: unknown) => request.patch(registration, { headers: await proof(request), data });
      expect((await updatePolicy({ ...before, version: "0" })).status()).toBe(400);
      expect((await request.patch(registration, { data: before })).status()).toBe(403);
      const guest = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
      try {
        await mode.click();
        await expect(policyForm.getByRole("option")).toHaveText(["Open registration", "Verified email required", "Invitation only", "Closed"]);
        await mode.press("ArrowDown");
        await mode.press("Escape");
        await expect(mode).toHaveAttribute("aria-expanded", "false");
        await expect(policyForm.getByRole("button", { name: "Save registration policy" })).toBeDisabled();
        await mode.press("End");
        await mode.press("Enter");
        await expect(mode).toHaveText("Closed");
        await expect(policyForm.getByRole("checkbox")).toBeDisabled();
        await policyForm.getByRole("button", { name: "Save registration policy" }).click();
        await expect(policyForm.getByRole("status")).toHaveText("Policy version " + (BigInt(before.version) + BigInt(1)));
        expect((await readPolicy()).mode).toBe("closed");
        expect((await updatePolicy(before)).status()).toBe(409);
        const user = "guest-" + crypto.randomUUID().slice(0, 10);
        const response = await guest.request.post("/api/auth/register", {
          headers: await proof(guest.request), data: { login: user, email: user + "@example.test", password: crypto.randomUUID() },
        });
        expect(response.status()).toBe(412);
      } finally {
        await guest.close();
        const current = await readPolicy();
        if (before.version !== current.version) {
          expect((await updatePolicy({ ...before, version: current.version })).status()).toBe(200);
          expect((await readPolicy()).mode).toBe(before.mode);
        }
      }
      await sections.getByRole("link", { name: "System email" }).click();
      await page.getByRole("button", { name: "Edit SMTP settings" }).click();
      await expect(page.getByPlaceholder("smtp.example.org")).toBeEnabled();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await sections.getByRole("link", { name: "Deployment" }).click();
      await expect(page.getByRole("heading", { name: "Deployment status" })).toBeVisible();
      await expect(page.locator("#deployment-settings").getByRole("form")).toHaveCount(4);
      await expect(page.locator("#deployment-network").getByRole("combobox")).toBeEnabled();
    } finally { await Promise.all([admin.close(), reader.context.close(), other.context.close()]); }
  });

  test("polls during Web capacity limits and automatically returns to live after Retry-After", async ({ browser }) => {
    const held: Response[] = [];
    const { context, page } = await session(browser, writerToken);
    const reader = await session(browser);
    const attempts: number[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname === `${api}/events`) attempts.push(Date.now()); });
    try {
      // 单独运行此用例时也要有足够的真实游标。倒序打开，已重播的订阅只会前进，不能与下一条合并。
      let cursor = await snapshot(reader.context.request);
      if (cursor.ids.length < 64) {
        for (let i = cursor.ids.length; i < 64; i++) await control("comment", { body: `Capacity cursor ${crypto.randomUUID()}` });
        cursor = await snapshot(reader.context.request);
      }
      // Node 复用读者的会话，避免 Chromium 对同源 HTTP/1.1 的并发连接限制。
      const url = new URL(`${api}/events`, reader.page.url());
      url.searchParams.set("epoch", cursor.epoch);
      const cookie = (await reader.context.cookies(url.href)).map(item => `${item.name}=${item.value}`).join("; ");
      for (const after of cursor.ids.slice(-64).reverse()) {
        const response = await fetch(url, { headers: { cookie, "last-event-id": after }, redirect: "error", signal: AbortSignal.timeout(90_000) });
        held.push(response);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/event-stream");
      }
      await expect.poll(async () => Number((await control("stats")).data.active_streams)).toBe(64);
      const limited = page.waitForResponse(r => new URL(r.url()).pathname === `${api}/events` && r.status() === 429);
      await page.goto(`/${repository}`);
      expect((await limited).headers()).toMatchObject({ "retry-after": "15", "x-opengit-stream-limit": "capacity" });
      const navigation = page.locator("nav[data-stream-status]");
      await expect(navigation).toHaveAttribute("data-stream-status", "POLLING");
      await expect(page.getByRole("button", { name: "Reconnect now" })).toHaveCount(0);
      await expect(page.getByText(/Live updates are unavailable/)).toHaveCount(0);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await control("comment", { body: `Capacity fallback ${crypto.randomUUID()}` });
      const newId = (await snapshot(context.request)).after;
      await expect(page.locator(`[data-event-ids~="${newId}"]`)).toHaveCount(1, { timeout: 25_000 });
      await expect.poll(() => attempts.length).toBe(2);
      expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(15_000);
      await expect(navigation).toHaveAttribute("data-stream-status", "POLLING");
      await held.shift()!.body!.cancel();
      await expect(navigation).toHaveAttribute("data-stream-status", "LIVE", { timeout: 25_000 });
      expect((await context.request.get("/api/notifications")).status()).toBe(200);
    } finally {
      await Promise.all(held.map(response => response.body?.cancel()));
      await Promise.all([context.close(), reader.context.close()]);
    }
    await expect.poll(async () => Number((await control("stats")).data.active_streams)).toBe(0);
  });

  test("recovers after all 64 real OpenGit subscription slots are exhausted", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      const saturated = await control("saturate-upstream");
      expect(saturated.data).toEqual({ activeStreams: "64", rejectedCode: 8 });
      expect((await context.request.get(`${api}/issues`)).status()).toBe(200);
      expect((await context.request.get(`${api}/archive?ref=main`)).status()).toBe(200);
      expect((await context.request.get("/api/notifications")).status()).toBe(200);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await expect.poll(async () => (await streamState(page)).ended).toBe(true);
      const unavailable = (await streamState(page)).frames;
      expect(unavailable).toContainEqual({ name: "live_unavailable", data: { retryable: true, reason: "capacity", retrySeconds: 15 } });
      expect(unavailable.every(frame => frame.id === undefined)).toBe(true);
      expect((await control("release-upstream")).data.activeStreams).toBe("0");
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await control("comment", { body: `After upstream capacity release ${crypto.randomUUID()}` });
      await awaitEvent(page, initial.after);
      await stopStream(page);
      await expect.poll(async () => String((await control("stats")).data.active_streams)).toBe("0");
    } finally { await context.close(); await control("release-upstream"); }
  });

  test("expires an active stream at its persisted absolute session deadline and releases its slot", async ({ browser }) => {
    const { context, page } = await session(browser);
    let replacement: Awaited<ReturnType<typeof session>> | undefined;
    try {
      const deadline = (await control("session-deadline", { login: "reader" })).data.expiresAt as number;
      const initial = await snapshot(context.request);
      expect(Date.now()).toBeLessThan(deadline);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      // 将一次性会话的真实 deadline 缩短为十秒，随后等待真实时间越界，未伪造 HTTP 或 SSE。
      await expect.poll(async () => (await streamState(page)).ended, { timeout: 25_000 }).toBe(true);
      expect(Date.now()).toBeGreaterThanOrEqual(deadline);
      expect((await streamState(page)).frames).toContainEqual({ name: "session_expired", data: { retryable: false } });
      expect((await context.request.get("/api/session")).status()).toBe(401);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(401);
      await expect.poll(async () => String((await control("stats")).data.active_streams)).toBe("0");
      replacement = await session(browser);
      const fresh = await snapshot(replacement.context.request);
      expect((await openStream(replacement.page, api, fresh.epoch, fresh.after)).status).toBe(200);
      await control("comment", { body: `After expired session reauthentication ${crypto.randomUUID()}` });
      await awaitEvent(replacement.page, fresh.after);
      await stopStream(replacement.page);
    } finally { await context.close(); await replacement?.context.close(); }
  });

  test("preserves real near-int64 event IDs through history, SSE and confirmed replay", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      const sequence = (await control("advance-event-sequence")).data.sequence as string;
      await control("comment", { body: `Real int64 event ${crypto.randomUUID()}` });
      const firstId = (BigInt(sequence) + BigInt(1)).toString();
      const history = await snapshot(context.request);
      expect(history.epoch).toBe(initial.epoch);
      expect(history.ids.at(-1)).toBe(firstId);
      expect(BigInt(firstId)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      const first = await awaitEvent(page, initial.after);
      expect(first.id).toBe(firstId);
      expect(first.data?.id).toBe(firstId);
      await control("comment", { body: `Real int64 replay ${crypto.randomUUID()}` });
      const second = await awaitEvent(page, firstId);
      expect(second.id).toBe((BigInt(firstId) + BigInt(1)).toString());
      await stopStream(page);
      expect((await openStream(page, api, initial.epoch, firstId)).status).toBe(200);
      await expect.poll(async () => (await streamState(page)).frames.filter(frame => frame.name === "opengit.event").map(frame => frame.id)).toEqual([second.id]);
      const complete = await snapshot(context.request);
      expect(complete.ids.slice(-2)).toEqual([firstId, second.id]);
      await stopStream(page);
    } finally { await context.close(); }
  });
});
