/**
 * [INPUT]: 临时真实 TLS OpenGit、本人及 reader/outsider 身份与真实 Web BFF。
 * [OUTPUT]: 建单、编辑、实时同步、状态、指派、版本冲突、权限及双语移动端交互验收。
 * [POS]: 只修改 runner 自有临时实例，缺少完整配置时不伪称真实验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { expect, test, type APIRequestContext, type Browser, type BrowserContext } from "@playwright/test";
const file = process.env.OPENGIT_TEST_TOKEN_FILE;
const readerFile = process.env.OPENGIT_TEST_READER_TOKEN_FILE;
const outsiderFile = process.env.OPENGIT_TEST_OUTSIDER_TOKEN_FILE;
const repo = process.env.OPENGIT_TEST_REPO ?? "";
const configured = Boolean(file && readerFile && outsiderFile && repo && process.env.OPENGIT_TEST_ALLOW_WRITES === "1");
if (process.env.OPENGIT_TEST_REQUIRE_LIVE === "1" && !configured) throw new Error("Issue acceptance requires the real disposable owner, reader and outsider identities.");
test.skip(!configured, "Requires the disposable live acceptance environment.");
const endpoint = `/api/repos/${repo}/issues`;
async function csrf(request: APIRequestContext) { const response = await request.get("/api/auth/csrf"); expect(response.status()).toBe(200); return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token }; }
async function actor(browser: Browser, tokenFile: string, locale = "en", width = 1440): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: process.env.OPENGIT_TEST_URL, locale, viewport: { width, height: 900 }, ignoreHTTPSErrors: true });
  const response = await context.request.post("/api/auth/session", { headers: await csrf(context.request), data: { token: readFileSync(tokenFile, "utf8").trim() } }); expect(response.status()).toBe(200); return context;
}
async function create(request: APIRequestContext, title = `Issue workflow ${crypto.randomUUID()}`) {
  const response = await request.post(endpoint, { headers: { ...await csrf(request), "idempotency-key": crypto.randomUUID() }, data: { title, body: "Real issue workflow body" } }); expect(response.status(), await response.text()).toBe(201); return (await response.json()).data.item;
}
test("creates once through the real browser and edits, closes and reopens", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const page = await context.newPage(); await page.goto(`/repos/${repo}/issues`);
    await page.getByRole("link", { name: "New issue", exact: true }).click();
    const title = `Browser issue ${crypto.randomUUID()}`;
    await page.getByLabel("Title", { exact: true }).fill(title); await page.getByLabel("Description", { exact: true }).fill("Browser created issue");
    await page.getByRole("button", { name: "Create issue", exact: true }).click();
    await expect(page).toHaveURL(/\/issues\/\d+$/); await expect(page.locator("h1")).toContainText(title);
    await page.getByText("Edit issue", { exact: true }).click(); const editor = page.getByRole("form", { name: "Edit issue", exact: true });
    await editor.getByLabel("Title", { exact: true }).fill(`${title} edited`); await editor.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.locator("h1")).toContainText(`${title} edited`);
    await page.getByRole("button", { name: "Close issue", exact: true }).click(); await expect(page.getByRole("button", { name: "Reopen issue", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Reopen issue", exact: true }).click(); await expect(page.getByRole("button", { name: "Close issue", exact: true })).toBeVisible();
  } finally { await context.close(); }
});
test("keeps an edit draft after a real version conflict and allows explicit retry", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const issue = await create(context.request); const path = `${endpoint}/${issue.number}`; const page = await context.newPage(); await page.goto(`/repos/${repo}/issues/${issue.number}`);
    await page.getByText("Edit issue", { exact: true }).click(); const editor = page.getByRole("form", { name: "Edit issue", exact: true }); await editor.getByLabel("Title", { exact: true }).fill("My retained draft");
    const updated = await context.request.patch(path, { headers: await csrf(context.request), data: { version: issue.version, title: "Concurrent edit" } }); expect(updated.status()).toBe(200);
    await editor.getByRole("button", { name: "Save changes", exact: true }).click(); await expect(editor.getByRole("alert")).toContainText("This issue changed");
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("My retained draft");
    await editor.getByRole("button", { name: "Load current version and keep draft", exact: true }).click();
    await expect(editor.getByRole("alert")).toHaveCount(0); await editor.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.locator("h1")).toContainText("My retained draft");
  } finally { await context.close(); }
});
test("applies atomic multiple assignees and rejects stale or mixed mutations", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const issue = await create(context.request); const path = `${endpoint}/${issue.number}`; const headers = await csrf(context.request);
    const assigned = await context.request.patch(path, { headers, data: { version: issue.version, assignees: ["reader", "writer"] } }); expect(assigned.status(), await assigned.text()).toBe(200); expect((await assigned.json()).data.item.assignees).toEqual(["reader", "writer"]);
    expect((await context.request.patch(path, { headers, data: { version: issue.version, assignees: [] } })).status()).toBe(409);
    expect((await context.request.patch(path, { headers, data: { version: issue.version, title: "mixed", assignees: [] } })).status()).toBe(400);
    const page = await context.newPage(); await page.goto(`/repos/${repo}/issues/${issue.number}`); await expect(page.getByText("reader · writer", { exact: true })).toBeVisible();
  } finally { await context.close(); }
});
test("enforces reader authorship, outsider denial, CSRF and idempotent creation", async ({ browser }) => {
  const owner = await actor(browser, file!); const reader = await actor(browser, readerFile!); const outsider = await actor(browser, outsiderFile!);
  try {
    const issue = await create(owner.request); const own = await create(reader.request); const headers = await csrf(reader.request);
    expect((await reader.request.patch(`${endpoint}/${issue.number}`, { headers, data: { version: issue.version, title: "Forbidden" } })).status()).toBe(403);
    expect((await reader.request.patch(`${endpoint}/${own.number}`, { headers, data: { version: own.version, state: "closed" } })).status()).toBe(200);
    expect((await reader.request.patch(`${endpoint}/${own.number}`, { headers, data: { version: "2", assignees: ["reader"] } })).status()).toBe(403);
    expect((await outsider.request.get(`${endpoint}/${issue.number}`)).status()).toBe(404);
    expect((await owner.request.patch(`${endpoint}/${issue.number}`, { data: { version: issue.version, title: "No CSRF" } })).status()).toBe(403);
    const idempotency = crypto.randomUUID(); const options = { headers: { ...await csrf(owner.request), "idempotency-key": idempotency }, data: { title: "Single issue", body: "Same request" } };
    const first = await owner.request.post(endpoint, options); const second = await owner.request.post(endpoint, options); expect(first.status()).toBe(201); expect(second.status()).toBe(201); expect((await second.json()).data.item.number).toBe((await first.json()).data.item.number);
  } finally { await owner.close(); await reader.close(); await outsider.close(); }
});
test("creates and reads a Chinese issue at 320 pixels", async ({ browser }) => {
  const context = await actor(browser, readerFile!, "zh-CN", 320);
  try {
    const page = await context.newPage(); await page.goto(`/repos/${repo}/issues/new`);
    await expect(page.getByLabel("标签，以逗号分隔", { exact: true })).toHaveCount(0);
    await page.getByLabel("标题", { exact: true }).fill(`中文 Issue ${crypto.randomUUID()}`); await page.getByLabel("描述", { exact: true }).fill("中文交互验收");
    await page.getByRole("button", { name: "创建 Issue", exact: true }).click(); await expect(page).toHaveURL(/\/issues\/\d+$/); await expect(page.getByRole("article").getByText("中文交互验收", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});

test("edits real label and milestone metadata through the browser", async ({ browser }) => {
  const proto = resolve(process.env.OPENGIT_PROTO_FILE || "../proto/opengit.proto");
  const definition = grpc.loadPackageDefinition(loadSync(proto, { includeDirs: [dirname(proto)], longs: String, defaults: true }));
  type Value = Record<string, unknown>;
  const Constructor = ((definition.opengit as Value).v1 as Value).OpenGit as new (target: string, credentials: grpc.ChannelCredentials, options: grpc.ChannelOptions) => grpc.Client & Record<string, unknown>;
  const client = new Constructor(process.env.OPENGIT_GRPC_TARGET!, grpc.credentials.createSsl(readFileSync(process.env.OPENGIT_GRPC_CA_FILE!)), { "grpc.ssl_target_name_override": process.env.OPENGIT_GRPC_SERVER_NAME || "localhost" });
  const metadata = new grpc.Metadata(); metadata.set("authorization", `Bearer ${readFileSync(file!, "utf8").trim()}`);
  const rpc = (method: string, input: Value) => new Promise<void>((accept, reject) => (client[method] as (input: Value, metadata: grpc.Metadata, options: grpc.CallOptions, callback: (error: Error | null) => void) => void).call(client, input, metadata, { deadline: new Date(Date.now() + 10_000) }, error => error ? reject(new Error("Metadata fixture RPC failed.")) : accept()));
  const context = await actor(browser, file!);
  try {
    const label = `label-${crypto.randomUUID().slice(0, 8)}`; const milestone = `milestone-${crypto.randomUUID().slice(0, 8)}`;
    await rpc("PutLabel", { repo, name: label, color: "22aa44" }); await rpc("PutMilestone", { repo, name: milestone });
    const issue = await create(context.request); const page = await context.newPage(); await page.goto(`/repos/${repo}/issues/${issue.number}`);
    await page.getByText("Edit labels and milestone", { exact: true }).click(); const form = page.getByRole("form", { name: "Edit labels and milestone", exact: true });
    await form.getByLabel("Labels, separated by commas", { exact: true }).fill(label); await form.getByLabel("Milestone", { exact: true }).fill(milestone);
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect.poll(async () => { const response = await context.request.get(`${endpoint}/${issue.number}`); return (await response.json()).data.item.labels; }).toEqual([label]);
    const response = await context.request.get(`${endpoint}/${issue.number}`); expect((await response.json()).data.item.milestone).toBe(milestone);
  } finally { client.close(); await context.close(); }
});
test("retries an unknown create result with the same idempotency key", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const page = await context.newPage(); await page.goto(`/repos/${repo}/issues/new`);
    const title = `Unknown result ${crypto.randomUUID()}`; const keys: string[] = [];
    await page.route(`**${endpoint}`, async route => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) { await route.fetch(); await route.abort("failed"); } else await route.continue();
    });
    await page.getByLabel("Title", { exact: true }).fill(title); await page.getByRole("button", { name: "Create issue", exact: true }).click();
    await expect(page.getByRole("form", { name: "New issue", exact: true }).getByRole("alert")).toContainText("Your draft is preserved"); await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);
    await page.getByRole("button", { name: "Create issue", exact: true }).click(); await expect(page).toHaveURL(/\/issues\/\d+$/);
    expect(keys).toHaveLength(2); expect(keys[1]).toBe(keys[0]);
    const result = await context.request.get(`${endpoint}?query=${encodeURIComponent(title)}`); expect((await result.json()).data.items).toHaveLength(1);
  } finally { await context.close(); }
});
test("paginates large Issue discussions, preserves drafts and refreshes the latest SSE comment", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await actor(browser, file!);
  try {
    const issue = await create(context.request); const path = `${endpoint}/${issue.number}`; const headers = await csrf(context.request);
    for (let index = 0; index < 201; index++) {
      const response = await context.request.post(`${path}/comments`, { headers: { ...headers, "idempotency-key": crypto.randomUUID() }, data: { body: `Paged Issue comment ${index}` } });
      expect(response.status(), await response.text()).toBe(201);
    }
    const response = await context.request.get(path); expect(response.status()).toBe(200); const detail = (await response.json()).data;
    expect(detail.comments).toHaveLength(50); expect(detail.commentsMore).toBe(true); expect(detail.timelineIncomplete).toBe(true);
    expect(detail.commentsNext).toBe(detail.comments.at(-1).id);
    const next = await context.request.get(`${path}/comments?after=${detail.commentsNext}&limit=200`); expect(next.status()).toBe(200);
    const pageResult = (await next.json()).data; expect(pageResult.comments).toHaveLength(151); expect(pageResult.more).toBe(false);
    expect(pageResult.comments.every((item: { id: string }) => BigInt(item.id) > BigInt(detail.commentsNext))).toBe(true);
    for (const query of ["after=-1", "after=0&after=1", "limit=201", "limit=0", "after=9223372036854775808"]) expect((await context.request.get(`${path}/comments?${query}`)).status()).toBe(400);
    const page = await context.newPage();
    let startHistory!: () => void; let releaseHistory!: () => void;
    const historyStarted = new Promise<void>(resolve => { startHistory = resolve; });
    const historyGate = new Promise<void>(resolve => { releaseHistory = resolve; });
    let intercepted = false;
    await page.route(/\/events\/history\?/, async route => {
      if (intercepted) { await route.continue(); return; }
      intercepted = true; startHistory(); await historyGate;
      await route.fulfill({ response: await route.fetch() });
    });
    await page.goto(`/repos/${repo}/issues/${issue.number}`);
    await historyStarted;
    const raced = `Comment between SSR and history ${crypto.randomUUID()}`;
    expect((await context.request.post(`${path}/comments`, { headers: { ...headers, "idempotency-key": crypto.randomUUID() }, data: { body: raced } })).status()).toBe(201);
    releaseHistory();
    await expect(page.getByText(raced, { exact: true })).toBeVisible({ timeout: 12_000 });
    await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
    await expect(page.getByText("Paged Issue comment 0", { exact: true })).toBeVisible();
    await expect(page.getByText("Paged Issue comment 200", { exact: true })).toBeVisible();
    await expect(page.getByText("Paged Issue comment 100", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/This timeline contains the earliest 200 events/)).toBeVisible();
    await page.getByLabel("Comment on issue", { exact: true }).fill("Retained discussion draft");
    const fresh = `Fresh paged SSE comment ${crypto.randomUUID()}`;
    expect((await context.request.post(`${path}/comments`, { headers: { ...headers, "idempotency-key": crypto.randomUUID() }, data: { body: fresh } })).status()).toBe(201);
    await expect(page.getByText(fresh, { exact: true })).toBeVisible({ timeout: 12_000 });
    await expect(page.getByLabel("Comment on issue", { exact: true })).toHaveValue("Retained discussion draft");
    for (let index = 0; index < 5; index++) { const more = page.getByRole("button", { name: "Load more comments", exact: true }); if (!await more.count()) break; await more.click(); await expect(page.getByRole("button", { name: "Loading comments…", exact: true })).toHaveCount(0); }
    await expect(page.getByText("Paged Issue comment 100", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Load more comments", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Comment on issue", { exact: true })).toHaveValue("Retained discussion draft");
  } finally { await context.close(); }
});
