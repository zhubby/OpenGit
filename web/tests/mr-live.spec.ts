/**
 * [INPUT]: 临时 TLS runner 的四种身份、真实 BFF 与一次性独立仓库。
 * [OUTPUT]: MR 短路由、编号边界、富文本新建和编辑、分支及 Fork 选择、快照、评审通知跳转、撤回、保护合并、队列权限与操作结果回读、讨论验收。
 * [POS]: 只修改 runner 自建临时数据，不接受常驻实例的默认写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { expect, test, type APIRequestContext } from "@playwright/test";
const enabled = process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1" && process.env.OPENGIT_TEST_ALLOW_WRITES === "1";
const names = { owner: "OPENGIT_TEST_TOKEN_FILE", reader: "OPENGIT_TEST_READER_TOKEN_FILE", writer: "OPENGIT_TEST_WRITER_TOKEN_FILE", outsider: "OPENGIT_TEST_OUTSIDER_TOKEN_FILE" };
const tokens = Object.fromEntries(Object.entries(names).map(([actor, key]) => [actor, process.env[key] ? readFileSync(process.env[key]!, "utf8").trim() : ""])) as Record<keyof typeof names, string>;
type Value = Record<string, unknown>;
let client: grpc.Client & Record<string, unknown>;
function rpc(method: string, input: Value, token = tokens.owner): Promise<Value> {
  if (!client) {
    const path = resolve(process.env.OPENGIT_PROTO_FILE || "../proto/opengit.proto");
    const loaded = grpc.loadPackageDefinition(loadSync(path, { includeDirs: [dirname(path)], longs: String, defaults: true, oneofs: true }));
    const namespace = (loaded.opengit as Record<string, unknown>).v1 as Record<string, unknown>;
    const Constructor = namespace.OpenGit as new (target: string, credentials: grpc.ChannelCredentials, options: grpc.ChannelOptions) => typeof client;
    client = new Constructor(process.env.OPENGIT_GRPC_TARGET!, grpc.credentials.createSsl(readFileSync(process.env.OPENGIT_GRPC_CA_FILE!)), { "grpc.ssl_target_name_override": process.env.OPENGIT_GRPC_SERVER_NAME || "localhost" });
  }
  const metadata = new grpc.Metadata(); metadata.set("authorization", `Bearer ${token}`);
  return new Promise((resolve, reject) => (client[method] as (input: Value, metadata: grpc.Metadata, options: grpc.CallOptions, callback: (error: Error | null, result: Value) => void) => void).call(client, input, metadata, { deadline: new Date(Date.now() + 10_000) }, (error, result) => error ? reject(error) : resolve(result)));
}
async function proof(request: APIRequestContext) { const response = await request.get("/api/auth/csrf"); expect(response.status()).toBe(200); return { origin: new URL(response.url()).origin, "x-csrf-token": (await response.json()).data.token }; }
async function login(request: APIRequestContext, actor: keyof typeof names = "owner") { const response = await request.post("/api/auth/session", { headers: await proof(request), data: { token: tokens[actor] } }); expect(response.status()).toBe(200); }
async function write(request: APIRequestContext, url: string, data: unknown, method = "POST", extra = {}) { return request.fetch(url, { method, data, headers: { ...await proof(request), ...extra } }); }
async function fixture() {
  const name = `mr-${randomUUID().slice(0, 12)}`; const repo = `alice/${name}`;
  await rpc("CreateRepository", { name, readme: true });
  const code = await rpc("ReadCode", { repo, action: "refs" }); const refs = Buffer.from(code.data as Uint8Array).toString("utf8"); const main = refs.split("\n").find(line => line.startsWith("refs/heads/main "))!.split(/\s+/)[1];
  await rpc("ChangeRef", { repo, name: "refs/heads/feature/mr", target: main, expected: "" });
  const feature = await rpc("CommitFile", { repo, branch: "feature/mr", path: "review.txt", content: Buffer.from("MR source content\n"), message: "MR fixture", expected: main });
  for (const [login, role] of [["reader", "1"], ["writer", "3"]]) await rpc("SetCollaborator", { repo, login, role });
  return { repo, main, head: String(feature.oid), path: `/api/repos/${repo}/pulls`, page: `/${repo}/pulls` };
}
async function create(request: APIRequestContext, f: Awaited<ReturnType<typeof fixture>>, extra = {}) { const response = await write(request, f.path, { title: "Real review acceptance", body: "真实评审内容", head: "feature/mr", base: "main", ...extra }); expect(response.status(), await response.text()).toBe(201); return (await response.json()).data.item as { number: string; version: string; title: string }; }
async function detail(request: APIRequestContext, path: string) { const response = await request.get(path); expect(response.status(), await response.text()).toBe(200); return (await response.json()).data; }

test.describe("real merge request and review", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!enabled, "MR writes require the disposable TLS runner.");
  test.afterAll(() => client?.close());

  test("rejects malformed MR numbers with a direct page 404 and API 400", async ({ request }) => {
    const f = await fixture();
    await login(request);
    for (const number of ["0", "01", "invalid", "9223372036854775808"]) {
      expect((await request.get(`${f.page}/${number}`, { maxRedirects: 0 })).status(), number).toBe(404);
      expect((await request.get(`${f.path}/${number}`, { maxRedirects: 0 })).status(), number).toBe(400);
    }
  });

  test("creates and paginates MR separately from Issue with safe projections", async ({ request }) => {
    const f = await fixture(); await login(request);
    const body = "## 变更清单\n\n" + "文".repeat(3000);
    const one = await create(request, f, { body }); const two = await create(request, f, { title: "Second real MR" });
    const first = await request.get(`${f.path}?limit=1`); expect(first.status()).toBe(200); const a = await first.json(); expect(a.data.items.map((item: Value) => item.number)).toEqual([one.number]);
    const next = await detail(request, `${f.path}?limit=1&after=${a.meta.nextAfter}`); expect(next.items[0].number).toBe(two.number);
    for (const item of a.data.items) { expect(typeof item.number).toBe("string"); expect(item).not.toHaveProperty("repo"); }
    expect(a.data.items[0].body).toBe(body);
    const path = `${f.path}/${one.number}`;
    const tooLong = "文".repeat(21846);
    expect((await write(request, f.path, { title: "Oversize", body: tooLong, head: "feature/mr", base: "main" })).status()).toBe(400);
    expect((await write(request, path, { version: one.version, body: tooLong }, "PATCH")).status()).toBe(400);
    const edited = body + "\n\n**完成**";
    expect((await write(request, path, { version: one.version, body: edited }, "PATCH")).status()).toBe(200);
    expect((await detail(request, path)).item.body).toBe(edited);
    expect((await request.get(`${f.path}?limit=0`)).status()).toBe(400); expect((await request.get(`${f.path}?after=0&after=1`)).status()).toBe(400);
  });

  test("rejects missing CSRF, wrong kind, stale version and unauthorized writers", async ({ request, playwright }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    expect((await request.post(f.path, { data: {} })).status()).toBe(403);
    const original = await detail(request, path); const patch = await write(request, path, { version: mr.version, title: "Changed title" }, "PATCH"); expect(patch.status()).toBe(200);
    expect((await write(request, path, { version: mr.version, body: "Stale write" }, "PATCH")).status()).toBe(409);
    const issue = await rpc("CreateIssue", { repo: f.repo, title: "Not an MR", body: "kind boundary" }); expect((await request.get(`${f.path}/${issue.number}`)).status()).toBe(404);
    const outsider = await playwright.request.newContext({ baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
    try { await login(outsider, "outsider"); expect((await outsider.get(path)).status()).toBe(404); expect((await write(outsider, f.path, { title: "x", body: "", head: "feature/mr", base: "main" })).status()).toBe(404); } finally { await outsider.dispose(); }
    await login(request, "reader"); expect((await write(request, f.path, { title: "x", body: "", head: "feature/mr", base: "main" })).status()).toBe(403);
    expect((await request.get(f.page + "/new", { maxRedirects: 0 })).status()).toBe(404);
    expect(original.status.head).toBe(f.head);
  });

  test("limits queue actions by role and confirms cancellation after the response is lost", async ({ page, request }) => {
    const f = await fixture();
    await login(page.request);
    const mr = await create(page.request, f);
    await rpc("SetRules", { repo: f.repo, requireMr: true, approvals: "1" });
    await rpc("MergeWith", { spec: { repo: f.repo, number: mr.number, head: f.head, base: f.main }, method: "merge", enqueue: true });
    const queuePath = f.path + "/queue";
    await login(request, "reader");
    const readOnly = await request.get(queuePath);
    expect((await readOnly.json()).meta.canManage).toBe(false);
    expect((await write(request, queuePath, { number: mr.number, action: "cancel" })).status()).toBe(403);
    await page.goto(f.page);
    const queue = page.getByRole("region", { name: "Merge queue" });
    await expect(page.getByRole("navigation", { name: "Repository navigation" })).toHaveAttribute("data-stream-status", "LIVE");
    await expect(queue.getByRole("button", { name: "Retry", exact: true })).toBeDisabled();
    const attempts: string[] = [];
    await page.route("**" + queuePath, async route => {
      attempts.push(route.request().method());
      const response = await route.fetch();
      expect(response.status()).toBe(204);
      await route.abort();
    });
    await queue.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(queue.getByRole("alert")).toBeVisible();
    await expect(queue.getByRole("status").filter({ hasText: "OPEN" })).toBeVisible();
    await expect(queue.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    expect((await detail(page.request, queuePath)).entries).toEqual([]);
    expect((await detail(page.request, f.path + "/" + mr.number)).item.state).toBe("open");
    await queue.getByRole("button", { name: "Refresh queue" }).press("Enter");
    await expect(queue.getByText("No queued merge requests.")).toBeVisible();
    expect(attempts).toEqual(["POST"]);
  });

  test("renders a browser create, diff, discussion and confirmed merge workflow", async ({ page }) => {
    const f = await fixture(); await login(page.request); await page.goto(f.page);
    const filter = page.getByRole("combobox", { name: "Filter merge requests" });
    await expect(page.locator("main select")).toHaveCount(0);
    await filter.click();
    await page.getByRole("option", { name: "Open", exact: true }).click();
    await expect(filter).toHaveText("Open");
    await page.getByRole("link", { name: "New MR", exact: true }).click();
    await expect(page).toHaveURL(f.page + "/new");
    const form = page.getByRole("form", { name: "New MR", exact: true });
    await expect(form.locator("select")).toHaveCount(0);
    await expect(form.getByRole("combobox", { name: "Fork source repository" })).toHaveText(f.repo);
    await expect(form.getByRole("combobox", { name: "Target branch" })).toHaveText("main");
    await form.getByLabel("Title", { exact: true }).fill("Browser MR acceptance");
    const head = form.getByRole("combobox", { name: "Source branch", exact: true });
    await head.click();
    await page.getByRole("option", { name: "main", exact: true }).click();
    const submit = form.getByRole("button", { name: "Create merge request", exact: true });
    await expect(submit).toBeDisabled();
    await head.click();
    await page.getByRole("option", { name: "feature/mr", exact: true }).click();
    const description = form.getByRole("textbox", { name: "Description", exact: true });
    await description.fill("Browser description");
    await description.press("ControlOrMeta+a");
    await form.getByRole("button", { name: "Bold", exact: true }).click();
    await expect(description.locator("strong")).toHaveText("Browser description");
    await submit.click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Browser MR acceptance"); await expect(page.getByRole("region", { name: "Diff for version 1", exact: true })).toContainText("MR source content");
    const summary = page.getByRole("region", { name: "Summary", exact: true });
    await expect(summary.locator("strong")).toHaveText("Browser description");
    await summary.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(summary.getByRole("textbox", { name: "Description" }).locator("strong")).toHaveText("Browser description");
    await summary.getByRole("button", { name: "Markdown", exact: true }).click();
    await summary.locator("textarea").fill("## Review checklist\n\n- [x] Checked");
    await summary.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(summary.getByRole("heading", { name: "Review checklist" })).toBeVisible();
    await expect(summary.getByRole("checkbox")).toBeChecked();
    await page.getByLabel("Comment on merge request", { exact: true }).fill("Browser discussion kept after reload"); const commentResponse = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/comments")); await page.getByRole("button", { name: "Post comment", exact: true }).click(); expect((await commentResponse).status()).toBe(201); await expect(page.getByLabel("Comment on merge request", { exact: true })).toHaveValue(""); await expect(page.getByRole("region", { name: "Discussion", exact: true }).getByText("Browser discussion kept after reload", { exact: true })).toBeVisible(); const confirmedComment = await detail(page.request, `${f.path}/${page.url().split("/").at(-1)}`); expect(confirmedComment.comments.some((comment: Value) => comment.body === "Browser discussion kept after reload")).toBe(true); await page.reload(); await expect(page.getByText("Browser discussion kept after reload", { exact: true })).toBeVisible();
    const merge = page.getByRole("button", { name: "Merge request", exact: true }); await expect(merge).toBeDisabled(); await page.getByLabel("I confirm merging the displayed source and target commits.", { exact: true }).check(); await expect(merge).toBeEnabled();
    const mergedResponse = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/merge")); await merge.click(); expect((await mergedResponse).status()).toBe(200);
    await expect(page.locator("h1")).toContainText("Browser MR acceptance"); await expect(page.getByRole("main").getByText(/^alice · feature\/mr → main · MERGED\s*$/)).toBeVisible();
    const merged = await detail(page.request, `${f.path}/${page.url().split("/").at(-1)}`); expect(merged.item.state).toBe("merged"); expect(merged.item.mergedOid).toMatch(/^[0-9a-f]{40}$/);
    const code = await rpc("ReadCode", { repo: f.repo, action: "file", revision: "main", path: "review.txt" }); expect(Buffer.from(code.data as Uint8Array).toString()).toBe("MR source content\n");
  });

  test("opens a review notification at its MR and displays the withdrawn approval after reload", async ({ page }) => {
    const f = await fixture();
    await login(page.request, "writer");
    const mr = await create(page.request, f);
    const key = { repo: f.repo, number: mr.number, head: f.head };
    const review = await rpc("Review", { ...key, verdict: "approve", body: "Reviewed version" });
    const notifications = async (after: string) => detail(page.request, `/api/notifications?limit=50&after=${after}`);
    await page.goto("/notifications");
    const inbox = page.getByRole("region", { name: "Inbox" });
    let after = "0";
    for (;;) {
      const notices = (await notifications(after)).notifications as { event: { id: string; repo: string; action: string }; read: boolean }[];
      const notice = notices.find(row => row.event.repo === review.repo && row.event.action === "review");
      if (notice) {
        expect(notice.read).toBe(false);
        await inbox.locator(`[data-notification-id="${notice.event.id}"]`).getByRole("link").click();
        await expect(page).toHaveURL(`${f.page}/${mr.number}`);
        expect((await notifications(after)).notifications).toContainEqual({ ...notice, read: true });
        break;
      }
      expect(notices).toHaveLength(50);
      after = notices[49].event.id;
      await expect(inbox.locator(`[data-notification-id="${after}"]`)).toBeVisible();
      await inbox.getByRole("button", { name: "Next notifications" }).click();
    }
    const history = page.getByRole("region", { name: "Review history" }).getByRole("article");
    await expect(history).toContainText("alice · APPROVED");
    await rpc("Unapprove", key);
    const result = await detail(page.request, `${f.path}/${mr.number}`);
    expect(result.status.approvals).toBe("0");
    expect(result.history.versions[0].reviews[0]).toMatchObject({ verdict: "approve", withdrawn: true });
    await page.reload();
    await expect(history).toContainText("alice · APPROVAL WITHDRAWN");
    await expect(history).toContainText("Reviewed version");
  });

  test("binds reviews to exact heads and invalidates approval after source advancement", async ({ request }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    await rpc("SetRules", { repo: f.repo, requireMr: true, approvals: "1" });
    await login(request, "writer"); const approved = await write(request, `${path}/reviews`, { head: f.head, verdict: "approve", body: "Exact snapshot approved" }); expect(approved.status()).toBe(201);
    await login(request); expect((await detail(request, path)).status.approvals).toBe("1");
    const commit = await rpc("CommitFile", { repo: f.repo, branch: "feature/mr", path: "next.txt", content: Buffer.from("New source\n"), message: "Advance source", expected: f.head });
    await login(request, "writer"); expect((await write(request, `${path}/reviews`, { head: f.head, verdict: "approve", body: "Stale approval" })).status()).toBe(409);
    await login(request); const current = await detail(request, path); expect(current.status.head).toBe(commit.oid); expect(current.status.approvals).toBe("0"); expect(current.status.reasons).toContain("approval required");
    expect((await write(request, `${path}/merge`, { head: f.head, base: f.main, method: "merge" })).status()).toBe(409);
    expect((await write(request, `${path}/merge`, { head: current.status.head, base: current.status.base, method: "merge" })).status()).toBe(412);
  });

  test("rejects old target confirmation and reads immutable snapshot diffs and history pages", async ({ request }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    const current = await detail(request, path);
    await rpc("CommitFile", { repo: f.repo, branch: "main", path: "target.txt", content: Buffer.from("Target advanced\n"), message: "Advance target", expected: f.main });
    expect((await write(request, `${path}/merge`, { head: current.status.head, base: current.status.base, method: "merge" })).status()).toBe(409);
    const history = await detail(request, `${path}/history?limit=1`); expect(history.versions).toHaveLength(1); expect(history.next).not.toBe("0");
    const older = await detail(request, `${path}/history?limit=1&before=${history.next}`); expect(older.versions[0].snapshot.version).toBe("1");
    const diff = await detail(request, `${path}/diff?version=1`); expect(diff.diff).toContain("MR source content"); expect(diff.diff).not.toContain("Target advanced"); expect((await request.get(`${path}/diff?version=999999`)).status()).toBe(404);
  });

  test("deduplicates inline comments, follows replies and resolves threads", async ({ request }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    const data = { body: "Inline discussion", path: "review.txt", line: "1", oid: f.head }; const headers = { "idempotency-key": randomUUID() };
    const first = await write(request, `${path}/comments`, data, "POST", headers); expect(first.status()).toBe(201); const comment = (await first.json()).data.comment;
    const again = await write(request, `${path}/comments`, data, "POST", headers); expect((await again.json()).data.comment.id).toBe(comment.id);
    await login(request, "reader"); const reply = await write(request, `${path}/comments`, { body: "Reader reply", replyTo: comment.id }, "POST", { "idempotency-key": randomUUID() }); expect(reply.status()).toBe(201);
    expect((await write(request, `${path}/comments`, { id: comment.id, body: comment.body, resolve: true }, "POST", { "idempotency-key": randomUUID() })).status()).toBe(403);
    await login(request); const resolved = await write(request, `${path}/comments`, { id: comment.id, body: comment.body, resolve: true }, "POST", { "idempotency-key": randomUUID() }); expect(resolved.status()).toBe(200);
    const result = await detail(request, path); expect(result.comments.filter((value: Value) => value.body === data.body)).toHaveLength(1); expect(result.comments.find((value: Value) => value.id === comment.id).resolved).toBe(true); expect(result.history.versions[0].comments).toHaveLength(2);
  });

  test("enforces reviewer identity, draft state and current merge permissions", async ({ request }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f, { draft: true }); const path = `${f.path}/${mr.number}`;
    expect((await write(request, `${path}/reviews`, { head: f.head, verdict: "approve", body: "Author approval" })).status()).toBe(412);
    expect((await write(request, path, { version: mr.version, draft: false }, "PATCH")).status()).toBe(200);
    expect((await write(request, `${path}/reviews`, { head: f.head, verdict: "approve", body: "Author approval" })).status()).toBe(403);
    await login(request, "reader"); expect((await write(request, `${path}/reviews`, { head: f.head, verdict: "comment", body: "Reader formal review" })).status()).toBe(403);
    await login(request, "writer"); expect((await write(request, `${path}/reviews`, { head: f.head, verdict: "changes", body: "Please change" })).status()).toBe(201);
    await login(request); const current = await detail(request, path); expect(current.status.reasons).toContain("changes requested");
    await login(request, "writer"); expect((await write(request, `${path}/merge`, { head: current.status.head, base: current.status.base, method: "merge" })).status()).toBe(403);
  });

  test("shows required check results and permits merge only after trusted success", async ({ request }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    const service = await rpc("MintToken", { repo: f.repo, name: "mr-check", role: "1", service: true, ttl: "600" });
    await rpc("SetRules", { repo: f.repo, requireMr: true, checks: [`${service.id}/build`] });
    expect((await detail(request, path)).status.reasons.length).toBeGreaterThan(0);
    await rpc("ReportCheck", { repo: f.repo, oid: f.head, name: "build", run: "1", status: "failure" }, String(service.token));
    let current = await detail(request, path); expect(current.checks[0].status).toBe("failure");
    expect((await write(request, `${path}/merge`, { head: current.status.head, base: current.status.base, method: "merge" })).status()).toBe(412);
    await rpc("ReportCheck", { repo: f.repo, oid: f.head, name: "build", run: "2", status: "success" }, String(service.token));
    current = await detail(request, path); expect(current.status.reasons).toEqual([]); expect(current.checks[0].status).toBe("success");
    await rpc("SetRefRule", { repo: f.repo, pattern: "refs/heads/main", mergeChecks: [`${service.id}/merge-build`] });
    expect((await detail(request, path)).status.reasons).toContain("merge preview required");
    const previewResponse = await write(request, `${path}/preview`, { head: current.status.head, base: current.status.base }); expect(previewResponse.status()).toBe(200); const preview = (await previewResponse.json()).data;
    await rpc("ReportCheck", { repo: f.repo, oid: preview.oid, name: "merge-build", run: "1", status: "success" }, String(service.token));
    const checkedPreview = await write(request, `${path}/preview`, { head: current.status.head, base: current.status.base }); expect((await checkedPreview.json()).data.checks[0].status).toBe("success");
    const merged = await write(request, `${path}/merge`, { head: current.status.head, base: current.status.base, method: "merge" }); expect(merged.status()).toBe(200); const result = (await merged.json()).data.item; expect(result.state).toBe("merged"); expect(result.mergedOid).toBe(preview.oid);
    await rpc("RevokeToken", { id: service.id });
  });

  test("creates private fork MR and allows only its author to publish updates", async ({ request, page }) => {
    const f = await fixture(); const forkName = `fork-${randomUUID().slice(0, 10)}`; const fork = `writer/${forkName}`;
    await rpc("ForkRepository", { repo: f.repo, name: forkName }, tokens.writer);
    const branch = await rpc("ReadCode", { repo: fork, action: "refs" }, tokens.writer); const refs = Buffer.from(branch.data as Uint8Array).toString(); const main = refs.split("\n").find(line => line.startsWith("refs/heads/main "))!.split(/\s+/)[1];
    const commit = await rpc("CommitFile", { repo: fork, branch: "main", path: "private.txt", content: Buffer.from("Private fork content\n"), message: "Private contribution", expected: main }, tokens.writer);
    await login(page.request, "writer");
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(f.page + "/new");
    const source = page.getByRole("combobox", { name: "Fork source repository" });
    const head = page.getByRole("combobox", { name: "Source branch", exact: true });
    await head.click();
    await page.getByRole("option", { name: "feature/mr", exact: true }).click();
    await source.click();
    await expect(page.getByRole("option")).toHaveText([f.repo, fork]);
    await page.getByRole("option", { name: fork, exact: true }).click();
    await expect(head).toHaveText("Select a branch");
    await head.click();
    await page.getByRole("option", { name: "main", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("Private fork contribution");
    await page.getByRole("textbox", { name: "Description", exact: true }).fill("Private changes");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Create merge request" }).click();
    await expect(page).toHaveURL(/\/pulls\/\d+$/);
    const path = `${f.path}/${page.url().split("/").at(-1)}`;
    await expect(page.getByRole("region", { name: "Diff for version 1" })).toContainText("Private fork content");
    const next = await rpc("CommitFile", { repo: fork, branch: "main", path: "private.txt", content: Buffer.from("Updated fork content\n"), message: "Advance private fork", expected: commit.oid }, tokens.writer);
    await login(request); const old = await detail(request, path); expect(old.status.head).toBe(commit.oid);
    expect((await write(request, `${path}/refresh`, { version: old.snapshots[0].version, head: next.oid })).status()).toBe(403);
    await login(request, "writer"); expect((await write(request, `${path}/refresh`, { version: old.snapshots[0].version, head: next.oid })).status()).toBe(200);
    const updated = await detail(request, path); expect(updated.status.head).toBe(next.oid); expect((await detail(request, `${path}/diff?version=${updated.snapshots[0].version}`)).diff).toContain("Updated fork content");
  });

  test("paginates 201 discussions without gaps and reauthorizes continuation", async ({ page, request, playwright }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    for (let index = 1; index <= 201; index++) await rpc("Comment", { repo: f.repo, number: mr.number, body: `Paged discussion ${index}` });
    const first = await detail(request, path); expect(first.comments).toHaveLength(50); expect(first.commentsMore).toBe(true); expect(first.commentsNext).toBe(first.comments.at(-1).id);
    const ids = first.comments.map((comment: Value) => String(comment.id)); let after = first.commentsNext; let more = first.commentsMore;
    while (more) { const page = await detail(request, `${path}/comments?after=${after}&limit=50`); for (const comment of page.comments) { expect(BigInt(comment.id)).toBeGreaterThan(BigInt(after)); ids.push(comment.id); } after = page.next; more = page.more; }
    expect(ids).toHaveLength(201); expect(new Set(ids).size).toBe(201);
    const reader = await playwright.request.newContext({ baseURL: process.env.OPENGIT_TEST_URL, ignoreHTTPSErrors: true });
    try { await login(reader, "reader"); expect((await reader.get(`${path}/comments?limit=1`)).status()).toBe(200); await rpc("SetCollaborator", { repo: f.repo, login: "reader", role: "0" }); expect((await reader.get(`${path}/comments?after=${first.commentsNext}`)).status()).toBe(404); } finally { await reader.dispose(); }
    expect((await request.get(`${path}/comments?after=-1`)).status()).toBe(400); expect((await request.get(`${path}/comments?limit=201`)).status()).toBe(400); expect((await request.get(`${path}/comments?after=0&after=1`)).status()).toBe(400);
    await login(page.request); await page.goto(`${f.page}/${mr.number}`); await expect(page.getByText("Paged discussion 201", { exact: true })).toBeVisible(); await expect(page.getByText("Paged discussion 100", { exact: true })).toHaveCount(0);
    for (let index = 0; index < 3; index++) { await page.getByRole("button", { name: "Load more comments", exact: true }).click(); await expect(page.getByText(`Paged discussion ${100 + index * 50}`, { exact: true })).toBeVisible(); }
    await expect(page.getByText("Paged discussion 201", { exact: true })).toBeVisible(); await expect(page.getByRole("button", { name: "Load more comments", exact: true })).toHaveCount(0);
  });

  test("continues byte-bounded comments and version-internal history above four MiB", async ({ request }) => {
    const f = await fixture(); await login(request); const mr = await create(request, f); const path = `${f.path}/${mr.number}`;
    for (let index = 1; index <= 70; index++) await rpc("Comment", { repo: f.repo, number: mr.number, body: `${index} ${"x".repeat(60_000)}`, path: "review.txt", line: "1", oid: f.head });
    const first = await detail(request, `${path}/comments?limit=200`); expect(first.comments.length).toBeGreaterThan(1); expect(first.comments.length).toBeLessThan(70); expect(first.more).toBe(true);
    const next = await detail(request, `${path}/comments?limit=200&after=${first.next}`); expect(next.more).toBe(false); expect(first.comments.length + next.comments.length).toBe(70); expect(BigInt(next.comments[0].id)).toBeGreaterThan(BigInt(first.next));
    const history = await detail(request, `${path}/history?limit=1`); expect(history.nextCursor).not.toBe("");
    const continuation = await detail(request, `${path}/history?limit=1&cursor=${encodeURIComponent(history.nextCursor)}`); expect(continuation.nextCursor).toBe(""); expect(history.versions[0].comments.length + continuation.versions[0].comments.length).toBe(70); expect(continuation.versions[0].snapshot.version).toBe(history.versions[0].snapshot.version);
    const aggregate = await detail(request, path); expect(aggregate.comments).toHaveLength(50); expect(aggregate.commentsMore).toBe(true); expect(aggregate.history.nextCursor).not.toBe("");
  });

  test("recovers a committed inline comment through its receipt without resending", async ({ page }) => {
    const f = await fixture(); await login(page.request);
    const mr = await create(page.request, f), path = `${f.path}/${mr.number}`;
    await page.goto(`${f.page}/${mr.number}`);
    let writes = 0;
    await page.route(`**${path}/comments`, async route => {
      if (route.request().method() !== "POST") return route.continue();
      writes++;
      expect((await route.fetch()).status()).toBe(201);
      await route.abort("failed");
    });
    const body = page.getByLabel("Comment on merge request", { exact: true });
    await body.fill("Check lost inline response");
    await page.getByLabel("File path (optional inline comment)").fill("review.txt");
    await page.getByLabel("Line", { exact: true }).fill("1");
    const confirmation = page.waitForResponse(response => response.url().endsWith(`/api/repos/${f.repo}/receipts`));
    await page.getByRole("button", { name: "Post comment", exact: true }).press("Enter");
    expect((await confirmation).status()).toBe(200);
    await expect(body).toHaveValue("");
    await expect(page.getByRole("region", { name: "Discussion", exact: true })).toContainText("Check lost inline response");
    const restored = await detail(page.request, path);
    expect(restored.comments.filter((entry: Value) => entry.body === "Check lost inline response")).toHaveLength(1);
    expect(writes).toBe(1);
  });

  test("keeps browser draft on stale edit and supports Chinese mobile review pages", async ({ page }) => {
    const f = await fixture(); await login(page.request); const mr = await create(page.request, f); const path = `${f.path}/${mr.number}`;
    await page.goto(`${f.page}/${mr.number}`); await page.getByRole("button", { name: "Edit", exact: true }).click(); await page.getByLabel("Title", { exact: true }).fill("Preserved stale browser draft");
    expect((await write(page.request, path, { version: mr.version, title: "Concurrent update" }, "PATCH")).status()).toBe(200);
    await page.getByRole("button", { name: "Save changes", exact: true }).click(); await expect(page.getByRole("main").getByRole("alert")).toContainText("version has changed"); await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Preserved stale browser draft");
    const save = page.getByRole("button", { name: "Save changes", exact: true });
    await expect(page.getByText("Concurrent update", { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
    expect((await detail(page.request, path)).item.title).toBe("Concurrent update");
    await page.getByRole("button", { name: "Keep my draft" }).press("Enter");
    await save.press("Enter");
    await expect.poll(async () => (await detail(page.request, path)).item.title).toBe("Preserved stale browser draft");
    const original = (await (await page.request.get("/api/account/preferences")).json()).data.language;
    try {
      const headers = await proof(page.request); expect((await page.request.patch("/api/account/preferences", { headers, data: { language: "zh-CN" } })).status()).toBe(200);
      await page.setViewportSize({ width: 320, height: 640 }); await page.reload(); await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN"); await expect(page.getByRole("heading", { name: "讨论", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      expect((await page.request.patch("/api/account/preferences", { headers: await proof(page.request), data: { language: original } })).status()).toBe(200);
    }
  });
});
