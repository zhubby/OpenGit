/**
 * [INPUT]: 隔离 TLS OpenGit、持久化 Web 会话、多用户令牌和临时故障控制端。
 * [OUTPUT]: 仓库短路由的导航同步状态、真实 SSE 代次恢复、503 等待期间禁止提前重连、上游八流容量、绝对到期、大 ID、撤权和资源释放验收。
 * [POS]: 扩展 live 套件，仅通过一次性 runner 启用，不替代页面自动恢复验收。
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

  test("polls real activity during capacity fallback and returns to live when a slot is free", async ({ browser }) => {
    const held = await session(browser);
    const client = await session(browser);
    try {
      const initial = await snapshot(held.context.request);
      expect((await openStream(held.page, api, initial.epoch, initial.after)).status).toBe(200);
      await client.page.goto(`/${repository}`);
      await expect(client.page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE_UNAVAILABLE");
      await control("comment", { body: `Capacity fallback ${crypto.randomUUID()}` });
      const expected = await snapshot(client.context.request);
      const newId = expected.ids.find(id => BigInt(id) > BigInt(initial.after))!;
      expect(newId).toBeTruthy();
      await expect(client.page.locator(`[data-event-ids~="${newId}"]`)).toHaveCount(1, { timeout: 38_000 });
      await expect(client.page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE_UNAVAILABLE");
      await stopStream(held.page);
      // 容量响应的 Retry-After 仍须遵守，页面可见不能提前重试。
      await client.page.waitForTimeout(15_100);
      await client.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(client.page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE", { timeout: 12_000 });
      expect((await client.context.request.get("/api/notifications")).status()).toBe(200);
    } finally { await held.context.close(); await client.context.close(); }
  });

  test("enforces account and global stream limits then releases slots on browser abort", async ({ browser }) => {
    const first = await session(browser);
    const sameAccount = await session(browser);
    const writer = await session(browser, writerToken);
    const ownerTokenFile = process.env.OPENGIT_TEST_TOKEN_FILE;
    const owner = await session(browser, ownerTokenFile ? readFileSync(ownerTokenFile, "utf8").trim() : process.env.OPENGIT_TEST_TOKEN!);
    try {
      const cursor = await snapshot(first.context.request);
      const sameCursor = await snapshot(sameAccount.context.request);
      const writerCursor = await snapshot(writer.context.request);
      const ownerCursor = await snapshot(owner.context.request);
      expect((await openStream(first.page, api, cursor.epoch, cursor.after)).status).toBe(200);
      const limited = await openStream(sameAccount.page, api, sameCursor.epoch, sameCursor.after);
      expect(limited.status).toBe(429);
      expect(limited.retryAfter).toBe("15");
      expect((await openStream(writer.page, api, writerCursor.epoch, writerCursor.after)).status).toBe(200);
      expect((await openStream(owner.page, api, ownerCursor.epoch, ownerCursor.after)).status).toBe(429);
      expect((await owner.context.request.get("/api/repos")).status()).toBe(200);
      expect((await owner.context.request.get(`${api}/issues`)).status()).toBe(200);
      expect((await owner.context.request.get("/api/notifications")).status()).toBe(200);
      await stopStream(first.page);
      await expect.poll(async () => (await openStream(owner.page, api, ownerCursor.epoch, ownerCursor.after)).status, { timeout: 10_000 }).toBe(200);
      await stopStream(owner.page);
      await stopStream(writer.page);
    } finally { await first.context.close(); await sameAccount.context.close(); await writer.context.close(); await owner.context.close(); }
  });

  test("recovers after all eight real OpenGit shared stream slots are exhausted", async ({ browser }) => {
    const { context, page } = await session(browser);
    try {
      const initial = await snapshot(context.request);
      const saturated = await control("saturate-upstream");
      expect(saturated.data).toEqual({ activeStreams: "8", rejectedCode: 8 });
      expect((await context.request.get(`${api}/issues`)).status()).toBe(200);
      expect((await context.request.get("/api/notifications")).status()).toBe(200);
      expect((await openStream(page, api, initial.epoch, initial.after)).status).toBe(200);
      await expect.poll(async () => (await streamState(page)).ended).toBe(true);
      const unavailable = (await streamState(page)).frames;
      expect(unavailable).toContainEqual({ name: "live_unavailable", data: { retryable: true } });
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
