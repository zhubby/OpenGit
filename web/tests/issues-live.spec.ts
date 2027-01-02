/**
 * [INPUT]: 临时真实 TLS OpenGit、本人及 reader/outsider 身份与真实 Web BFF。
 * [OUTPUT]: 双语回复与依赖选项、短路由建单、富文本回读、标签管理与下拉选择、实时同步、附件补传、回执核对、不可预览文件只读保护、分支冲突、权限及双语移动端交互验收。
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
for (const locale of ["en", "zh-CN"]) test(`localizes replies and dependency relations in ${locale}`, { tag: "@i18n" }, async ({ browser }) => {
  const context = await actor(browser, file!, locale);
  try {
    const issue = await create(context.request);
    const response = await context.request.post(`${endpoint}/${issue.number}/comments`, {
      headers: { ...await csrf(context.request), "idempotency-key": crypto.randomUUID() }, data: { body: "Test reply target" },
    });
    expect(response.status(), await response.text()).toBe(201);
    const { id } = (await response.json()).data.comment;
    const page = await context.newPage();
    await page.goto(`/${repo}/issues/${issue.number}`);
    const select = page.locator("#issue-relation-type");
    await expect(select.locator('option[value="depends-on"]')).toHaveText(locale === "en" ? "Depends on" : "依赖");
    await select.selectOption("depends-on");
    await page.locator(`#comment-${id}`).getByRole("button", { name: locale === "en" ? "Reply" : "回复", exact: true }).click();
    await expect(page.locator("form").filter({ has: page.locator("#issue-comment") }))
      .toContainText((locale === "en" ? "Replying to #" : "回复 #") + id);
  } finally { await context.close(); }
});

test("creates once through the real browser and edits, closes and reopens", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const page = await context.newPage(); await page.goto(`/${repo}/issues`);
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
test("round-trips visual formatting and Markdown, renders GFM safely and edits the saved description", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const page = await context.newPage();
    await page.goto(`/${repo}/issues/new`);
    const form = page.getByRole("form", { name: "New issue", exact: true });
    const description = form.getByRole("textbox", { name: "Description", exact: true });
    await form.getByLabel("Title", { exact: true }).fill(`Formatted issue ${crypto.randomUUID()}`);
    await expect(description).toHaveAttribute("contenteditable", "true");
    await description.fill("Reproduction");
    await description.press("ControlOrMeta+a");
    await form.getByRole("button", { name: "Bold", exact: true }).click();
    await expect(description.locator("strong")).toHaveText("Reproduction");
    await form.getByRole("button", { name: "Markdown", exact: true }).click();
    const source = form.locator("textarea");
    await expect(source).toHaveValue(/\*\*Reproduction\*\*/);
    const markdown = [
      await source.inputValue(), "## Checklist", "- [x] Confirmed", "| Step | Result |\n| --- | --- |\n| Build | OK |",
      "[Reference](https://example.test/docs)", "[unsafe](javascript:alert%281%29)", "<script>void 0</script>",
    ].join("\n\n");
    await source.fill(markdown);
    await form.getByRole("button", { name: "Rich text", exact: true }).click();
    await expect(description.locator("h2")).toHaveText("Checklist");
    const task = description.locator("li").filter({ hasText: "Confirmed" });
    await expect(task.getByRole("checkbox")).toBeChecked();
    await expect(task).toHaveCSS("display", "flex");
    await form.getByRole("button", { name: "Create issue", exact: true }).click();
    await expect(page).toHaveURL(/\/issues\/\d+$/);
    await page.reload();
    const article = page.getByRole("article");
    await expect(article.locator("strong")).toHaveText("Reproduction");
    await expect(article.getByRole("heading", { name: "Checklist", level: 2 })).toBeVisible();
    await expect(article.getByRole("checkbox")).toBeChecked();
    await expect(article.getByRole("table")).toContainText("Build");
    await expect(article.getByRole("link", { name: "Reference" })).toHaveAttribute("href", "https://example.test/docs");
    await expect(article.locator('a[href^="javascript:" i], script, [onload]')).toHaveCount(0);
    const path = `${endpoint}/${new URL(page.url()).pathname.split("/").at(-1)}`;
    expect((await (await context.request.get(path)).json()).data.item.body).toBe(markdown);
    await page.getByText("Edit issue", { exact: true }).click();
    const edit = page.getByRole("form", { name: "Edit issue", exact: true });
    const updated = edit.getByRole("textbox", { name: "Description", exact: true });
    await expect(updated.locator("strong")).toHaveText("Reproduction");
    await updated.fill("Verified fix");
    await updated.press("ControlOrMeta+a");
    await edit.getByRole("button", { name: "Italic", exact: true }).click();
    await expect(updated.locator("em")).toHaveText("Verified fix");
    await edit.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(article.locator("em")).toHaveText("Verified fix");
  } finally { await context.close(); }
});

test("manages labels in a dialog and selects multiple labels and assignees without a milestone at 320 pixels", async ({ browser }) => {
  const context = await actor(browser, file!, "en", 320);
  try {
    const page = await context.newPage();
    const suffix = crypto.randomUUID().slice(0, 8);
    const labels = [`bug, ui-${suffix}`, `needs-review-${suffix}`];
    const unused = `unused-${suffix}`;
    const manage = page.getByRole("button", { name: "Manage labels", exact: true });
    const dialog = page.getByRole("dialog", { name: "Manage labels", exact: true });
    const button = (name: string) => dialog.getByRole("button", { name, exact: true });
    async function add(name: string) {
      await dialog.getByLabel("Label name", { exact: true }).fill(name);
      await button("Create label").click();
      await expect(button(`Edit ${name}`)).toBeVisible();
    }
    async function remove(name: string) {
      await button(`Delete ${name}`).click();
      await button("Confirm deletion").click();
    }
    await page.goto(`/${repo}/issues`);
    await manage.click();
    await add(labels[0]);
    await button(`Edit ${labels[0]}`).click();
    await dialog.getByLabel("Color", { exact: true }).fill("#22aa44");
    await dialog.getByLabel("Label description", { exact: true }).fill("UI regression");
    await expect(dialog.getByLabel("Color", { exact: true })).toHaveValue("#22aa44");
    await expect(dialog.getByLabel("Choose a color", { exact: true })).toHaveValue("#22aa44");
    await button("Save changes").click();
    await expect(dialog.getByText("UI regression", { exact: true })).toBeVisible();
    await add(unused);
    await remove(unused);
    await expect(button(`Edit ${unused}`)).toHaveCount(0);
    const saved = (await (await context.request.get(`${endpoint}/labels`)).json()).data.labels;
    expect(saved).toContainEqual({ name: labels[0], color: "22aa44", description: "UI regression" });
    expect(saved).not.toContainEqual(expect.objectContaining({ name: unused }));
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await button("Close").click();
    await page.getByRole("link", { name: "New issue", exact: true }).click();
    const form = page.getByRole("form", { name: "New issue", exact: true });
    const title = `Picker workflow ${suffix}`;
    await form.getByLabel("Title", { exact: true }).fill(title);
    await form.getByLabel("Description", { exact: true }).fill("Retained draft");
    await manage.click();
    await add(labels[1]);
    await button("Close").click();
    await expect(form.getByLabel("Title", { exact: true })).toHaveValue(title);
    await expect(form.getByRole("textbox", { name: "Description" })).toHaveText("Retained draft");
    await form.getByRole("combobox", { name: "Labels", exact: true }).click();
    for (const name of labels) await form.getByRole("option", { name, exact: true }).click();
    await page.keyboard.press("Escape");
    await form.getByRole("combobox", { name: "Assignees", exact: true }).click();
    const search = form.getByLabel("Search Assignees", { exact: true });
    await expect(form.getByRole("option", { name: "reader", exact: true })).toBeVisible();
    await expect(form.getByRole("option", { name: "outsider", exact: true })).toHaveCount(0);
    await search.fill("READ");
    await expect(form.getByRole("option", { name: "writer", exact: true })).toHaveCount(0);
    await expect(form.getByRole("option", { name: "reader", exact: true })).toBeVisible();
    await search.press("Enter");
    await search.fill("writer");
    await form.getByRole("option", { name: "writer", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(form.getByRole("combobox", { name: "Milestone", exact: true })).toContainText("No milestone");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await form.getByRole("button", { name: "Create issue", exact: true }).click();
    await expect(page).toHaveURL(/\/issues\/\d+$/);
    const path = `${endpoint}/${new URL(page.url()).pathname.split("/").at(-1)}`;
    const issue = (await (await context.request.get(path)).json()).data.item;
    expect(issue).toMatchObject({ title, body: "Retained draft", labels, milestone: "", assignees: ["reader", "writer"] });
    await page.getByRole("link", { name: "All issues", exact: true }).click();
    await manage.click();
    await remove(labels[0]);
    await expect(dialog.getByRole("alert")).toContainText("still in use");
    await expect(button(`Edit ${labels[0]}`)).toBeVisible();
  } finally { await context.close(); }
});

test("keeps an edit draft after a real version conflict and allows explicit retry", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const issue = await create(context.request); const path = `${endpoint}/${issue.number}`; const page = await context.newPage(); await page.goto(`/${repo}/issues/${issue.number}`);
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
    const page = await context.newPage(); await page.goto(`/${repo}/issues/${issue.number}`); await expect(page.locator("dd").filter({ hasText: "reader · writer" })).toBeVisible();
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
    expect((await reader.request.get(`${endpoint}/assignees`)).status()).toBe(403);
    expect((await outsider.request.get(`${endpoint}/assignees`)).status()).toBe(404);
    expect((await owner.request.get(`${endpoint}/assignees?query=a&query=b`)).status()).toBe(400);
    const label = { name: "forbidden", color: "ffaacc" };
    expect((await reader.request.post(`${endpoint}/labels`, { headers, data: label })).status()).toBe(403);
    expect((await owner.request.post(`${endpoint}/labels`, { data: label })).status()).toBe(403);
    expect((await outsider.request.get(`${endpoint}/labels`)).status()).toBe(404);
    expect((await owner.request.patch(`${endpoint}/${issue.number}`, { data: { version: issue.version, title: "No CSRF" } })).status()).toBe(403);
    const idempotency = crypto.randomUUID(); const options = { headers: { ...await csrf(owner.request), "idempotency-key": idempotency }, data: { title: "Single issue", body: "Same request" } };
    const first = await owner.request.post(endpoint, options); const second = await owner.request.post(endpoint, options); expect(first.status()).toBe(201); expect(second.status()).toBe(201); expect((await second.json()).data.item.number).toBe((await first.json()).data.item.number);
  } finally { await owner.close(); await reader.close(); await outsider.close(); }
});
test("creates and reads a Chinese issue at 320 pixels", { tag: "@i18n" }, async ({ browser }) => {
  const context = await actor(browser, readerFile!, "zh-CN", 320);
  try {
    const page = await context.newPage(); await page.goto(`/${repo}/issues/new`);
    await expect(page.getByRole("form").getByRole("combobox", { name: /标签|里程碑|指派人/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "标签管理" })).toHaveCount(0);
    await page.getByLabel("标题", { exact: true }).fill(`中文 Issue ${crypto.randomUUID()}`); await page.getByLabel("描述", { exact: true }).fill("中文交互验收");
    await page.getByRole("button", { name: "创建议题", exact: true }).click(); await expect(page).toHaveURL(/\/issues\/\d+$/); await expect(page.getByRole("article").getByText("中文交互验收", { exact: true })).toBeVisible();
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
    const issue = await create(context.request); const page = await context.newPage(); await page.goto(`/${repo}/issues/${issue.number}`);
    await page.getByText("Edit labels and milestone", { exact: true }).click(); const form = page.getByRole("form", { name: "Edit labels and milestone", exact: true });
    await form.getByRole("combobox", { name: "Labels", exact: true }).click();
    await form.getByRole("option", { name: label, exact: true }).click();
    await page.keyboard.press("Escape");
    const milestones = form.getByRole("combobox", { name: "Milestone", exact: true });
    await milestones.click();
    await form.getByRole("option", { name: milestone, exact: true }).click();
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    const savedIssue = async () => (await (await context.request.get(`${endpoint}/${issue.number}`)).json()).data.item;
    await expect.poll(savedIssue).toMatchObject({ labels: [label], milestone });
    await expect(page.locator("dd").filter({ hasText: milestone })).toBeVisible();
    await milestones.click();
    await form.getByRole("option", { name: "No milestone", exact: true }).click();
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect.poll(savedIssue).toMatchObject({ labels: [label], milestone: "" });
    await page.reload();
    await expect(page.locator("dd").filter({ hasText: "No milestone" })).toBeVisible();
  } finally { client.close(); await context.close(); }
});
test("reuses the same idempotency key after a request failed before reaching the server", async ({ browser }) => {
  const context = await actor(browser, file!);
  try {
    const page = await context.newPage(); await page.goto(`/${repo}/issues/new`);
    const title = `Unknown result ${crypto.randomUUID()}`; const keys: string[] = [];
    await page.route(`**${endpoint}`, async route => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) await route.abort("failed"); else await route.continue();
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
    await page.goto(`/${repo}/issues/${issue.number}`);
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

test("retries only pending attachments and confirms lost Issue and comment responses without duplicate writes", async ({ browser }) => {
  const context = await actor(browser, file!, "en", 320);
  const title = `Receipt ${crypto.randomUUID()}`;
  const files = [
    { name: "说明.txt", mimeType: "text/plain", buffer: Buffer.from("中文说明\n") },
    { name: "sample.bin", mimeType: "application/octet-stream", buffer: Buffer.from([0, 255, 4, 8]) },
  ];
  try {
    const page = await context.newPage();
    const form = page.getByRole("form", { name: "New issue", exact: true });
    const submit = form.getByRole("button", { name: "Create issue", exact: true });
    const receipts = `/api/repos/${repo}/receipts`;
    let uploads = 0, creates = 0, comments = 0;
    await page.route(`**${endpoint}/attachments`, async route => {
      if (++uploads === 2) await route.fulfill({ status: 429, headers: { "Retry-After": "2" },
        json: { error: { code: "UPSTREAM_UNAVAILABLE", retryable: true, requestId: "attachment.trace" } } });
      else await route.continue();
    });
    await page.route(`**${endpoint}`, async route => {
      if (route.request().method() !== "POST") return route.continue();
      creates++;
      expect((await route.fetch()).status()).toBe(201);
      await route.abort("failed");
    });
    await page.goto(`/${repo}/issues/new`);
    await form.getByLabel("Title", { exact: true }).fill(title);
    await form.locator('input[type="file"]').setInputFiles(files);
    await expect(form.getByText("attachment.trace")).toBeVisible();
    await expect(submit).toBeDisabled();
    const retry = form.getByRole("button", { name: "Retry pending files" });
    await expect(retry).toBeDisabled();
    await expect(retry).toBeEnabled();
    await retry.press("Enter");
    await expect(submit).toBeEnabled();
    expect(uploads).toBe(3);
    const [receipt] = await Promise.all([page.waitForResponse(response => response.url().endsWith(receipts)), submit.click()]);
    expect(receipt.status()).toBe(200);
    await expect(page).toHaveURL(/\/issues\/\d+$/);
    expect(creates).toBe(1);
    const number = new URL(page.url()).pathname.split("/").at(-1)!;
    expect((await receipt.json()).data).toEqual({ number });
    const path = `${endpoint}/${number}`;
    const issue = (await (await context.request.get(path)).json()).data.item;
    expect(issue.title).toBe(title);
    expect(issue.attachments).toHaveLength(2);
    for (const selected of files) {
      const saved = issue.attachments.find((entry: { name: string }) => entry.name === selected.name);
      expect(saved).toMatchObject({ bound: true, number });
      const download = await context.request.get(`${endpoint}/attachments/${saved.id}`);
      expect(download.status()).toBe(200);
      expect(await download.body()).toEqual(selected.buffer);
    }
    await page.route(`**${path}/comments`, async route => {
      if (route.request().method() !== "POST") return route.continue();
      comments++;
      expect((await route.fetch()).status()).toBe(201);
      await route.abort("failed");
    });
    const content = `Reply ${crypto.randomUUID()}`;
    const comment = page.getByLabel("Comment on issue", { exact: true });
    await comment.fill(content);
    const [reply] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith(receipts)),
      page.getByRole("button", { name: "Comment", exact: true }).click(),
    ]);
    expect(reply.status()).toBe(200);
    await expect(comment).toHaveValue("");
    await expect(page.getByText(content, { exact: true })).toHaveCount(1);
    expect(comments).toBe(1);
    const saved = (await (await context.request.get(path)).json()).data.comments;
    expect(saved).toHaveLength(1);
    expect((await reply.json()).data).toEqual({ number, id: saved[0].id });
  } finally { await context.close(); }
});

test("keeps truncated, binary and invalid UTF-8 files out of the text editor", async ({ browser }) => {
  const context = await actor(browser, file!, "en");
  const api = `/api/repos/${repo}`;
  const branch = "preview-" + crypto.randomUUID().slice(0, 8);
  try {
    const headers = await csrf(context.request);
    const response = await context.request.get(api + "/code", { params: { action: "file", revision: "main", path: "src/example.txt" } });
    const { oid } = (await response.json()).data;
    expect((await context.request.post(api + "/refs", { headers, data: { name: branch, target: oid } })).status()).toBe(201);
    const samples = [
      { path: "README.md", buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 65), reason: /exceeds 2 MiB/ },
      { path: "nul.bin", buffer: Buffer.from([65, 0, 66]), reason: /binary/ },
      { path: "encoding.txt", buffer: Buffer.from([65, 255, 66]), reason: /binary/ },
    ];
    const files = [];
    for (const { path, buffer } of samples) {
      const upload = await context.request.post(api + "/upload", { headers,
        multipart: { file: { name: path, mimeType: "application/octet-stream", buffer } } });
      expect(upload.status()).toBe(201);
      files.push({ path, uploadId: (await upload.json()).data.uploadId, branch, message: "Preview edge cases", expected: oid });
    }
    expect((await context.request.post(api + "/commit", { headers, data: { files } })).status()).toBe(200);
    const page = await context.newPage();
    for (const { path, reason } of samples) {
      await page.goto(`/${repo}/tree/${path}?ref=${branch}`);
      await expect(page.getByText(reason)).toBeVisible();
      await expect(page.getByRole("button", { name: "Edit file", exact: true })).toHaveCount(0);
    }
  } finally { await context.close(); }
});

test("reviews a concurrent Git edit then reuses the staged upload and new branch after a rejected commit", async ({ browser }) => {
  const context = await actor(browser, file!, "en", 320);
  const api = `/api/repos/${repo}`;
  const path = "src/example.txt";
  const branch = "ux-" + crypto.randomUUID().slice(0, 8);
  const read = async (revision: string) => (await (await context.request.get(api + "/code", { params: { action: "file", revision, path } })).json()).data;
  try {
    const { oid } = await read("main");
    const headers = await csrf(context.request);
    expect((await context.request.post(api + "/refs", { headers, data: { name: branch, target: oid } })).status()).toBe(201);
    const page = await context.newPage();
    await page.goto(`/${repo}/tree/${path}?ref=${branch}`);
    await page.getByRole("button", { name: "Edit file", exact: true }).click();
    const form = page.getByRole("form", { name: "Edit file", exact: true });
    const submit = form.getByRole("button", { name: "Commit changes" });
    await form.getByLabel("File content").fill("Retained draft");
    await form.getByLabel("Commit message").fill("Retain my draft");
    const editor = await actor(browser, file!);
    try {
      const concurrent = await editor.request.post(api + "/commit", { headers: await csrf(editor.request),
        data: { path, branch, expected: oid, content: "Concurrent edit", message: "Change head" } });
      expect(concurrent.status()).toBe(200);
    } finally { await editor.close(); }
    await submit.click();
    await form.getByRole("button", { name: "Check branch and compare" }).click();
    await expect(form.locator("pre")).toContainText("- Concurrent edit");
    await expect(form.locator("pre")).toContainText("+ Retained draft");
    await expect(submit).toBeDisabled();
    await form.getByRole("button", { name: "Keep my draft" }).press("Enter");
    await expect(form.getByLabel("File content")).toHaveValue("Retained draft");
    await submit.click();
    await expect(form).toHaveCount(0);
    expect(Buffer.from((await read(branch)).dataBase64, "base64").toString()).toBe("Retained draft");

    const attached = Buffer.from([0, 255, 0, 14, 128]);
    const otherBranch = branch + "-upload";
    const ids: string[] = [];
    let branches = 0, uploads = 0;
    await page.goto(`/${repo}/tree/${path}?ref=${branch}`);
    await page.getByRole("button", { name: "Edit file", exact: true }).press("Enter");
    await form.getByRole("checkbox", { name: "Create a new branch from this commit" }).check();
    await form.getByLabel("Commit branch").fill(otherBranch);
    await form.getByLabel("Commit message").fill("Submit binary file");
    await form.locator('input[type="file"]').setInputFiles({ name: "raw.bin", mimeType: "application/octet-stream", buffer: attached });
    await page.route(`**${api}/refs`, async route => { branches++; await route.continue(); });
    await page.route(`**${api}/upload`, async route => { uploads++; await route.continue(); });
    await page.route(`**${api}/commit`, async route => {
      ids.push(route.request().postDataJSON().uploadId);
      if (ids.length === 1) await route.fulfill({ status: 429, headers: { "Retry-After": "1" }, json: { error: { retryable: true, requestId: "git.throttle" } } });
      else await route.continue();
    });
    await submit.press("Enter");
    await expect(form.getByText("git.throttle")).toBeVisible();
    await expect(submit).toBeDisabled();
    await expect(submit).toBeEnabled();
    await submit.press("Enter");
    await expect(form).toHaveCount(0);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(ids[0]).toBe(ids[1]);
    expect(uploads).toBe(1);
    expect(branches).toBe(1);
    expect(Buffer.from((await read(otherBranch)).dataBase64, "base64")).toEqual(attached);
  } finally { await context.close(); }
});
