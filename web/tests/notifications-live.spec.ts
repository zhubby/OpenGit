/**
 * [INPUT]: 隔离真实 OpenGit、多用户令牌、关注通知和仅回环的 fixture 控制入口。
 * [OUTPUT]: 未读摘要、两类通知游标与已读参数校验、轮询、来源类型与短链接、来源解析失败保留未读、首次刷新恢复及续页失败时保留前页。
 * [POS]: 完整真实验收的通知场景，普通 fixture 回归默认跳过。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type Notice = { event: { id: string; repo: string; actor: string; action: string; number: string }; read: boolean };
const readerFile = process.env.OPENGIT_TEST_READER_TOKEN_FILE;
const readerToken = readerFile ? readFileSync(readerFile, "utf8").trim() : "";
const controlUrl = process.env.OPENGIT_TEST_CONTROL_URL;
const repository = process.env.OPENGIT_TEST_REPO ?? "";
const enabled = Boolean(readerToken && controlUrl && repository && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && !enabled) throw new Error("Notification acceptance requires reader token, repository and isolated fixture control.");

async function proof(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  return { "x-csrf-token": (await response.json()).data.token as string, origin: new URL(response.url()).origin };
}
async function login(request: APIRequestContext) {
  const response = await request.post("/api/auth/session", { headers: await proof(request), data: { token: readerToken } });
  expect(response.status()).toBe(200);
  expect((await response.json()).data.login).toBe("reader");
}
async function control(request: APIRequestContext, action: string, body: Record<string, string>) {
  const response = await request.post(`${controlUrl}/${action}`, { data: body });
  expect(response.status(), await response.text()).toBe(200);
}
async function notices(request: APIRequestContext, query = "limit=200"): Promise<Notice[]> {
  const response = await request.get(`/api/notifications?${query}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).data.notifications;
}
async function show(page: Page) {
  await login(page.request);
  await page.goto("/notifications");
  await expect(page.getByRole("region", { name: "Inbox" }).locator("[data-notification-id]")).not.toHaveCount(0);
}
async function visibleRefresh(page: Page) {
  // 首屏通知来自 SSR，先验证 React 已处理输入，再发送不可重放的原生事件。
  const search = page.getByRole("textbox", { name: "Search OpenGit" });
  const clear = page.getByRole("button", { name: "Clear search", exact: true });
  await expect.poll(async () => {
    await search.fill("");
    await search.fill("notification-hydration-check");
    return clear.isVisible();
  }).toBe(true);
  await clear.click();
  await expect(search).toHaveValue("");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
}

async function allNotices(request: APIRequestContext, unread = false): Promise<Notice[]> {
  const output: Notice[] = []; let after = "0";
  for (;;) {
    const page = await notices(request, `limit=200&after=${after}${unread ? "&unread=true" : ""}`);
    output.push(...page); if (page.length < 200) return output;
    const next = page.at(-1)!.event.id; expect(BigInt(next)).toBeGreaterThan(BigInt(after)); after = next;
  }
}

test.describe("real OpenGit notifications", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!enabled, "Set extended live fixture credentials and control URL.");
  test.beforeEach(async ({ request }) => {
    test.skip(test.info().project.name !== "desktop", "Live acceptance runs once in the desktop project.");
    await control(request, "grant", { login: "reader", role: "read" });
  });

  test("paginates redacted notifications and refuses malformed read ids", async ({ request }) => {
    await login(request);
    const first = await request.get("/api/notifications?limit=50");
    expect(first.status()).toBe(200);
    const initial = await first.json();
    expect(initial.data.notifications).toHaveLength(50);
    const next = await notices(request, `after=${initial.meta.nextAfter}&limit=50`);
    expect(next.length).toBeGreaterThan(0);
    expect(next.length).toBeLessThanOrEqual(50);
    const all = await allNotices(request); expect(all.length).toBeGreaterThan(50); expect(new Set(all.map(item => item.event.id)).size).toBe(all.length);
    const combined: Notice[] = [...initial.data.notifications, ...next];
    for (let index = 1; index < combined.length; index += 1) expect(BigInt(combined[index].event.id) > BigInt(combined[index - 1].event.id)).toBe(true);
    for (const notice of combined) {
      expect(Object.keys(notice.event).sort()).toEqual(["action", "actor", "created", "id", "number", "repo"]);
      expect(notice.event).not.toHaveProperty("detail");
    }
    for (const query of ["unread=", "unread=true&unread=false", "limit=1&limit=2", "after=-1", "limit=0", "unknown=1",
      "beforeImport=0", "beforeImport=01", "beforeImport=1&after=1", "beforeImport=1&beforeImport=2", "beforeImport=9223372036854775808"]) {
      expect((await request.get(`/api/notifications?${query}`)).status()).toBe(400);
    }
    const before = (await notices(request, "limit=200&unread=true")).map(notice => notice.event.id);
    const headers = await proof(request);
    for (const data of [{}, { id: "00" }, { id: "000" }, { id: 0 }, { id: 1 }, { id: "-1" }, { id: "1", all: true },
      { id: "import:0" }, { id: "import:01" }, { id: "import:9223372036854775808" }, { id: "import:1", all: true }]) {
      const response = await request.post("/api/notifications/read", { headers, data });
      expect(response.status()).toBe(400);
    }
    expect((await notices(request, "limit=200&unread=true")).map(notice => notice.event.id)).toEqual(before);
  });

  test("recovers from an initial failure and refreshes the last page every 30 seconds and when visible", async ({ page }) => {
    test.setTimeout(55_000);
    await login(page.request);
    await page.route("**/api/notifications?*unread=false*", route => route.fulfill({ status: 503 }), { times: 1 });
    await page.goto("/notifications");
    const inbox = page.getByRole("region", { name: "Inbox" });
    await expect(inbox.getByRole("alert")).toHaveText("Notifications could not be refreshed.");
    await expect(inbox.getByText("All caught up.")).toHaveCount(0);
    await visibleRefresh(page);
    await expect(inbox.getByRole("alert")).toHaveCount(0);
    await expect(inbox.locator("[data-notification-id]")).toHaveCount(50);
    let total = (await allNotices(page.request)).length;
    while (total % 50 === 0 || total % 50 >= 48) { await control(page.request, "comment", { body: `Prepare unfinished page ${crypto.randomUUID()}` }); total++; }
    for (let index = 0; index < Math.floor(total / 50); index++) {
      const response = page.waitForResponse(value => value.url().includes("/api/notifications?") && !value.url().includes("unread=true"));
      await inbox.getByRole("button", { name: "Next notifications", exact: true }).click(); await response;
      await expect(inbox.locator("[data-notification-id]")).toHaveCount(index === Math.floor(total / 50) - 1 ? total % 50 : 50);
    }
    await expect(inbox.getByRole("button", { name: "Next notifications", exact: true })).toBeDisabled();
    const before = total % 50;
    await control(page.request, "comment", { body: `Notification timer ${crypto.randomUUID()}` });
    await expect(inbox.locator("[data-notification-id]")).toHaveCount(before + 1, { timeout: 38_000 });
    await control(page.request, "comment", { body: `Notification visibility ${crypto.randomUUID()}` });
    await visibleRefresh(page);
    await expect(inbox.locator("[data-notification-id]")).toHaveCount(before + 2);
    await expect(inbox.getByRole("button", { name: "Previous notifications", exact: true })).toBeEnabled();
  });

  test("keeps the confirmed inbox page and retries the exact cursor with the keyboard", async ({ page }) => {
    await show(page);
    const inbox = page.getByRole("region", { name: "Inbox" });
    const ids = () => inbox.locator("[data-notification-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-notification-id")));
    const first = await ids();
    expect(first).toHaveLength(50);
    const marker = "notifications-page-503";
    const path = `**/api/notifications?after=${first.at(-1)}&limit=50&unread=false`;
    await page.route(path, route => route.fulfill({ status: 503, json: { error: { requestId: marker, retryable: true } } }), { times: 1 });
    await inbox.getByRole("button", { name: "Next notifications" }).press("Enter");
    await expect(inbox.getByText(marker)).toBeVisible();
    expect(await ids()).toEqual(first);
    const retry = inbox.getByRole("button", { name: /Retry|Try again/ });
    const response = page.waitForResponse(path);
    await retry.press("Enter");
    const expected = (await (await response).json()).data.notifications.map((item: Notice) => item.event.id);
    await expect.poll(ids).toEqual(expected);
    await inbox.getByRole("button", { name: "Previous notifications" }).press("Enter");
    await expect.poll(ids).toEqual(first);
  });

  test("persists one browser read and resolves its stable repository source", async ({ page }) => {
    await show(page);
    const unread = await notices(page.request, "limit=200&unread=true");
    expect(unread.length).toBeGreaterThan(1);
    const target = unread[0].event.id;
    const other = unread[1].event.id;
    const inbox = page.getByRole("region", { name: "Inbox" });
    await inbox.locator(`[data-notification-id="${target}"]`).getByRole("button", { name: /^Mark as read:/ }).click();
    await expect(inbox.locator(`[data-notification-id="${target}"]`)).toContainText(" · Read");
    await page.reload();
    await expect(inbox.locator(`[data-notification-id="${target}"]`)).toContainText(" · Read");
    const persisted = await notices(page.request);
    expect(persisted.find(notice => notice.event.id === target)?.read).toBe(true);
    expect(persisted.find(notice => notice.event.id === other)?.read).toBe(false);
    const lookup = `/api/repository-lookup/${unread[1].event.repo}`;
    const [owner, name] = repository.split("/");
    expect((await (await page.request.get(lookup)).json()).data).toEqual({ owner, name });
    for (const query of ["number=0", "number=01", "number=9223372036854775808", "number=1&number=2", "extra=1"]) {
      expect((await page.request.get(lookup + "?" + query)).status()).toBe(400);
    }
    const link = inbox.locator(`[data-notification-id="${other}"]`).getByRole("link");
    const url = lookup + "?number=1";
    await page.route(url, route => route.fulfill({ status: 503 }), { times: 1 });
    await link.click();
    await expect(inbox.getByRole("alert")).toHaveText("Notification source is unavailable.");
    await expect(page).toHaveURL("/notifications");
    expect((await notices(page.request)).find(notice => notice.event.id === other)?.read).toBe(false);
    const issueLookup = page.waitForResponse(url);
    await link.click();
    expect((await (await issueLookup).json()).data).toEqual({ owner, name, kind: "issue" });
    await expect(page).toHaveURL(`/${repository}/issues/1`);
    expect((await notices(page.request)).find(notice => notice.event.id === other)?.read).toBe(true);
    await page.goto("/notifications");
    await page.getByRole("button", { name: "Unread", exact: true }).click();
    await expect(inbox.locator(`[data-notification-id="${target}"]`)).toHaveCount(0);
    await expect(inbox.locator(`[data-notification-id="${other}"]`)).toHaveCount(0);
  });

  test("removes existing notifications after repository access is revoked without new activity", async ({ page }) => {
    await show(page);
    try {
      await control(page.request, "grant", { login: "reader", role: "remove" });
      await visibleRefresh(page);
      const inbox = page.getByRole("region", { name: "Inbox" });
      await expect(inbox.locator("[data-notification-id]")).toHaveCount(0);
      await expect(inbox.getByText("All caught up.")).toBeVisible();
      expect(await notices(page.request)).toHaveLength(0);
      await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    } finally { await control(page.request, "grant", { login: "reader", role: "read" }); }
  });

  test("keeps the complete unread summary after the first fifty notifications are read", async ({ page }) => {
    await login(page.request);
    const firstPage = await notices(page.request, "limit=50");
    expect(firstPage).toHaveLength(50);
    for (const notice of firstPage) {
      const response = await page.request.post("/api/notifications/read", { headers: await proof(page.request), data: { id: notice.event.id } });
      expect(response.status()).toBe(204);
    }
    const remaining = await allNotices(page.request, true);
    expect(remaining.length).toBeGreaterThan(0);
    const firstPageIds = new Set(firstPage.map(notice => notice.event.id));
    for (const notice of remaining) expect(firstPageIds.has(notice.event.id)).toBe(false);
    await page.goto("/");
    const summary = page.getByRole("region", { name: "Home summary" });
    const compact = page.getByRole("region", { name: "Pending items" });
    await expect(summary).toContainText(`${remaining.length} unread`);
    const bell = page.getByRole("banner").getByRole("button", { name: `Notifications (${remaining.length})`, exact: true });
    await expect(bell).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: /Notifications/ })).toHaveCount(0);
    await expect(compact.getByRole("status")).toHaveText(String(remaining.length));
    const compactCount = Math.min(8, remaining.length);
    await expect(compact.locator("[data-notification-id]")).toHaveCount(compactCount);
    expect(await compact.locator("[data-notification-id]").evaluateAll(elements => elements.map(element => element.getAttribute("data-notification-id")))).toEqual(remaining.slice(0, compactCount).map(notice => notice.event.id));
    const refreshed = page.waitForResponse(response => response.url().includes("/api/notifications?") && response.url().includes("unread=true"));
    await visibleRefresh(page);
    expect((await refreshed).status()).toBe(200);
    await expect(summary).toContainText(`${remaining.length} unread`);
    await expect(compact.locator("[data-notification-id]")).toHaveCount(compactCount);
    await page.reload();
    await expect(summary).toContainText(`${remaining.length} unread`);
    await expect(bell).toBeVisible();
    await expect(compact.getByRole("status")).toHaveText(String(remaining.length));
    expect((await allNotices(page.request, true)).map(notice => notice.event.id)).toEqual(remaining.map(notice => notice.event.id));
  });

  test("accepts the protocol zero sentinel to mark all notifications read", async ({ request }) => {
    await login(request);
    const before = await notices(request, "limit=200&unread=true");
    test.skip(before.length === 0, "The fixture has no unread notifications for this assertion.");
    const response = await request.post("/api/notifications/read", { headers: await proof(request), data: { id: "0" } });
    expect(response.status()).toBe(204);
    expect(await notices(request, "limit=200&unread=true")).toHaveLength(0);
  });
});
