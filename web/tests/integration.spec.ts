/**
 * [INPUT]: 真实 Next.js BFF、OpenGit TLS 地址、临时个人令牌和隔离测试仓库。
 * [OUTPUT]: 个人令牌登录、已登录访问登录页、会话、代码、克隆与归档、项目续页与故障重试、建仓与评论幂等及请求标识、主页最新活动与短路由跳转、真实 SSE 与退出的进程验收。
 * [POS]: 默认只读 smoke，显式允许写入时才在可丢弃实例建仓和添加评论。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const target = process.env.OPENGIT_GRPC_TARGET?.trim();
const tokenFile = process.env.OPENGIT_TEST_TOKEN_FILE?.trim();
const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : process.env.OPENGIT_TEST_TOKEN?.trim();
const configuredRepository = process.env.OPENGIT_TEST_REPO?.trim() ?? "";
const requireLive = process.env.OPENGIT_TEST_REQUIRE_LIVE === "1";
const allowWrites = process.env.OPENGIT_TEST_ALLOW_WRITES === "1";
const mainRef = process.env.OPENGIT_TEST_MAIN_REF ?? "main";
const alternateRef = process.env.OPENGIT_TEST_ALTERNATE_REF ?? "feature/web-p0";
const issueNumber = process.env.OPENGIT_TEST_ISSUE_NUMBER ?? "1";
const integrationConfigured = Boolean(target && token);

function repositoryParts(value: string): [string, string] | null {
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]{0,79})\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})$/.exec(value);
  return match ? [match[1], match[2]] : null;
}

const parts = repositoryParts(configuredRepository);
if (requireLive && (!integrationConfigured || !parts || !allowWrites)) {
  throw new Error("Full live acceptance requires OPENGIT_GRPC_TARGET, OPENGIT_TEST_TOKEN_FILE or OPENGIT_TEST_TOKEN, OPENGIT_TEST_REPO and OPENGIT_TEST_ALLOW_WRITES=1.");
}
const repositoryPath = parts ? parts.map(encodeURIComponent).join("/") : "";
const apiRepository = `/api/repos/${repositoryPath}`;
const pageRepository = `/${repositoryPath}`;

async function csrfProof(request: APIRequestContext): Promise<{ "x-csrf-token": string; origin: string }> {
  const csrf = await request.get("/api/auth/csrf");
  expect(csrf.status(), await csrf.text()).toBe(200);
  const body = await csrf.json();
  expect(body.data.token).toMatch(/^[0-9a-f-]{68}$/);
  return { "x-csrf-token": body.data.token, origin: new URL(csrf.url()).origin };
}

async function login(request: APIRequestContext): Promise<{ login: string }> {
  const response = await request.post("/api/auth/session", { data: { token }, headers: await csrfProof(request) });
  expect(response.status(), await response.text()).toBe(200);
  const body = await response.json();
  expect(body.data.login).toMatch(/^[^\s]{1,256}$/);
  expect(JSON.stringify(body).includes(token as string)).toBe(false);
  return body.data;
}

async function browserLogin(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Sample personal token")).toHaveCount(0);
  const tokenTab = page.getByRole("tab", { name: "Personal token login", exact: true });
  // 服务端先渲染密码面板。等令牌面板完成切换后再提交一次登录。
  await expect.poll(async () => {
    await tokenTab.click();
    return tokenTab.getAttribute("aria-selected");
  }).toBe("true");
  await page.getByLabel("OpenGit personal token").fill(token as string);
  await page.getByRole("button", { name: /Open session/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("region", { name: "Recent repositories" })).toBeVisible();
}

function requireRepository(): void {
  test.skip(!parts, "Set OPENGIT_TEST_REPO=owner/name to exercise repository-scoped routes.");
}

function requireWritableFixture(): void {
  requireRepository();
  test.skip(!allowWrites, "Set OPENGIT_TEST_ALLOW_WRITES=1 only for a disposable repository with the documented fixture.");
}

test.describe("real OpenGit BFF integration", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!integrationConfigured, "Set a live OpenGit target and temporary personal token to run this suite.");
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "desktop", "Live acceptance runs once in the desktop project.");
  });

  test("authenticates and reads repositories through the real BFF", async ({ request }) => {
    const health = await request.get("/api/health");
    expect(health.status(), await health.text()).toBe(200);
    expect((await health.json()).data.ready).toBe(true);
    const identity = await login(request);
    const session = await request.get("/api/session");
    expect(session.status(), await session.text()).toBe(200);
    const sessionBody = await session.json();
    expect(sessionBody.data.login).toBe(identity.login);
    expect(JSON.stringify(sessionBody).includes(token as string)).toBe(false);
    const repositories = await request.get("/api/repos?limit=1");
    expect(repositories.status(), await repositories.text()).toBe(200);
    const body = await repositories.json();
    expect(Array.isArray(body.data.repositories)).toBe(true);
    expect(JSON.stringify(body).includes(token as string)).toBe(false);
    for (const repository of body.data.repositories) {
      expect(repository).not.toHaveProperty("detail");
      expect(repository).not.toHaveProperty("rules");
      expect(repository).not.toHaveProperty("checks");
    }
  });

  test("reads the selected repository and redacted event history", async ({ request }) => {
    requireRepository();
    await login(request);
    const repository = await request.get(apiRepository);
    expect(repository.status(), await repository.text()).toBe(200);
    const body = await repository.json();
    expect(body.data.repository.owner).toBe(parts![0]);
    expect(body.data.repository.name).toBe(parts![1]);
    const history = await request.get(`${apiRepository}/events/history?limit=1`);
    expect(history.status(), await history.text()).toBe(200);
    const historyBody = await history.json();
    expect(Array.isArray(historyBody.data.events)).toBe(true);
    expect(historyBody.data.events.length).toBeGreaterThan(0);
    expect(JSON.stringify(historyBody).includes(token as string)).toBe(false);
    for (const event of historyBody.data.events) expect(event).not.toHaveProperty("detail");
  });

  test("renders the real P0 repository and issue browser path", async ({ page }) => {
    requireRepository();
    await browserLogin(page);
    await page.goto("/explore");
    await page.getByRole("link", { name: `Open repository ${configuredRepository}`, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(configuredRepository);
    await expect(page.getByRole("region", { name: "Repository activity" })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText("About");
    await expect(page.getByRole("complementary", { name: "Repository information" })).toContainText("Releases");
    await page.getByRole("link", { name: "Code", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Repository ref" })).toBeVisible();
    await page.getByRole("button", { name: "Clone", exact: true }).click();
    await expect(page.getByRole("link", { name: /^Download archive/ })).toHaveAttribute("href", `${apiRepository}/archive?ref=${encodeURIComponent(mainRef)}`);
    await page.goto(`${pageRepository}/issues`);
    const issue = page.getByRole("region", { name: "Repository issues" }).locator(`a[href="${pageRepository}/issues/${issueNumber}"]`);
    await issue.click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByLabel("Comment on issue")).toBeVisible();
  });

  test("navigates nested source paths, a slash branch and a Chinese file", async ({ page }) => {
    requireWritableFixture();
    await browserLogin(page);
    await page.goto(`${pageRepository}/tree`);
    await page.getByRole("region", { name: "Directory contents" }).getByRole("link", { name: /^src directory$/ }).click();
    await page.getByRole("region", { name: "Directory contents" }).getByRole("link", { name: /^example\.txt oid / }).click();
    await expect(page.getByRole("region", { name: "Source of src/example.txt" })).toContainText("main branch content");
    const refNavigation = page.getByRole("navigation", { name: "Repository ref" });
    const refTrigger = refNavigation.getByRole("button", { name: /Select branch|选择分支/ });
    await expect(refTrigger).toHaveAttribute("aria-expanded", "false");
    await refTrigger.click();
    await expect(refNavigation.getByRole("menu", { name: /Branches|分支/ })).toBeVisible();
    await expect(refNavigation.getByRole("menuitem", { name: mainRef, exact: true })).toHaveAttribute("aria-current", "page");
    await refNavigation.getByRole("menuitem", { name: alternateRef, exact: true }).click();
    await expect(refTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("region", { name: "Source of src/example.txt" })).toContainText("feature branch content");
    const clone = page.getByRole("button", { name: "Clone", exact: true });
    await clone.click();
    await expect(page.getByRole("link", { name: /^Download archive/ })).toHaveAttribute("href", `${apiRepository}/archive?ref=${encodeURIComponent(alternateRef)}`);
    await clone.press("Escape");
    await page.getByRole("navigation", { name: "Code path" }).getByRole("link", { name: "ROOT", exact: true }).click();
    await page.getByRole("region", { name: "Directory contents" }).getByRole("link", { name: /^docs directory$/ }).click();
    await page.getByRole("region", { name: "Directory contents" }).getByRole("link", { name: /^中文说明\.md oid / }).click();
    const chineseCode = await page.request.get(`${apiRepository}/code?${new URLSearchParams({ action: "file", revision: alternateRef, path: "docs/中文说明.md" })}`);
    expect(chineseCode.status(), await chineseCode.text()).toBe(200);
    await expect(page.getByRole("region", { name: "Source of docs/中文说明.md" })).toContainText("真实 OpenGit 中文路径");
  });

  test("downloads a real tar archive and compares its files with OpenGit code", async ({ page, context }, testInfo) => {
    requireWritableFixture();
    await browserLogin(page);
    await page.goto(`${pageRepository}/tree?ref=${encodeURIComponent(mainRef)}`);
    await page.getByRole("button", { name: "Clone", exact: true }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: /^Download archive/ }).click();
    const download = await downloadPromise;
    const archivePath = testInfo.outputPath("repository.tar");
    await download.saveAs(archivePath);
    expect(await download.failure()).toBeNull();
    expect(download.suggestedFilename()).toMatch(/\.tar$/);
    for (const path of ["README.md", "src/example.txt", "docs/中文说明.md"]) {
      const query = new URLSearchParams({ action: "file", revision: mainRef, path });
      const code = await context.request.get(`${apiRepository}/code?${query}`);
      expect(code.status(), await code.text()).toBe(200);
      const body = await code.json();
      expect(body.data.truncated).toBe(false);
      const archived = execFileSync("tar", ["-xOf", archivePath, path]);
      expect(archived.equals(Buffer.from(body.data.dataBase64, "base64"))).toBe(true);
    }
  });

  test("posts a browser comment and reads it back after refresh", async ({ page, context }) => {
    requireWritableFixture();
    await browserLogin(page);
    await page.goto(`${pageRepository}/issues/${issueNumber}`);
    const body = `Browser live acceptance ${crypto.randomUUID()}`;
    await page.getByLabel("Comment on issue").fill(body);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Comment on issue")).toHaveValue("");
    await page.reload();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    const detail = await context.request.get(`${apiRepository}/issues/${issueNumber}`);
    expect(detail.status(), await detail.text()).toBe(200);
    const result = await detail.json();
    expect([...new Map([...result.data.comments, ...(result.data.recentComments ?? [])].map((comment: { id: string; body: string }) => [comment.id, comment] as const)).values()].filter((comment: { body: string }) => comment.body === body)).toHaveLength(1);
    await page.goto("/");
    const activity = page.getByRole("region", { name: "Recent activity" });
    const rows = activity.getByRole("listitem");
    await expect(rows.first()).toContainText(body);
    await expect(rows.first()).toContainText(result.data.item.title);
    expect(await rows.count()).toBeLessThanOrEqual(5);
    await rows.first().getByRole("link").click();
    await expect(page).toHaveURL(`${pageRepository}/issues/${issueNumber}`);
  });

  test("continues project queries with the last returned cursor", async ({ page }) => {
    const request = page.request;
    requireWritableFixture();
    const { login: owner } = await login(request);
    const headers = await csrfProof(request);
    const created = [];
    for (let i = 0; i < 2; i++) {
      const response = await request.post("/api/projects", {
        headers, data: { owner, name: `cursor-${crypto.randomUUID()}` },
      });
      expect(response.status(), await response.text()).toBe(201);
      created.push((await response.json()).data.project);
    }
    const first = await request.get(`/api/projects?owner=${owner}&limit=1&after=${BigInt(created[0].cursor) - BigInt(1)}`);
    expect(first.status()).toBe(200);
    expect((await first.json()).data).toEqual({ projects: [created[0]], next: created[0].cursor });
    const second = await request.get(`/api/projects?owner=${owner}&limit=1&after=${created[0].cursor}`);
    expect(second.status()).toBe(200);
    expect((await second.json()).data).toEqual({ projects: [created[1]], next: created[1].cursor });
    await page.goto("/projects");
    const projects = page.getByRole("region", { name: "Projects" });
    const last = projects.getByRole("heading", { name: created[1].name });
    await expect(last).toBeVisible();
    const continuation = `**/api/projects?after=${created[1].cursor}&limit=50`;
    await page.route(continuation, route => route.fulfill({ status: 503, json: { error: { requestId: "projects-retry" } } }), { times: 1 });
    await projects.getByRole("button", { name: "Load more projects" }).click();
    await expect(projects.getByText("projects-retry")).toBeVisible();
    await expect(last).toBeVisible();
    const finalPage = page.waitForResponse(continuation);
    await projects.getByRole("button", { name: "Try again" }).press("Enter");
    expect((await (await finalPage).json()).data).toEqual({ projects: [], next: "0" });
    await expect(projects.getByRole("button")).toHaveCount(0);
    await expect(last).toBeVisible();
    const end = await request.get("/api/projects?after=9223372036854775807");
    expect((await end.json()).data).toEqual({ projects: [], next: "0" });
    for (const query of ["after=9223372036854775808", "limit=201", "after=1&after=2", "closed=2", "owner=x&bad=1"]) {
      expect((await request.get(`/api/projects?${query}`)).status(), query).toBe(400);
    }
  });

  test("preserves request IDs and distinguishes a replay from a conflicting repository write", async ({ request }) => {
    requireWritableFixture();
    const { login: owner } = await login(request);
    const key = crypto.randomUUID();
    const headers = { ...await csrfProof(request), "idempotency-key": key, "x-request-id": "repo.trace-1" };
    const data = { owner, name: `receipt-${key}`, branch: "main", description: "initial", readme: false, public: false };
    const first = await request.post("/api/repos", { headers, data });
    expect(first.status(), await first.text()).toBe(201);
    expect(first.headers()["x-request-id"]).toBe("repo.trace-1");
    const replay = await request.post("/api/repos", { headers: { ...headers, "x-request-id": "repo.trace-2" }, data });
    expect(replay.status()).toBe(201);
    expect((await replay.json()).data.repository).toEqual((await first.json()).data.repository);
    const conflict = await request.post("/api/repos", { headers, data: { ...data, description: "different" } });
    expect(conflict.status()).toBe(409);
    expect(conflict.headers()["x-request-id"]).toBe("repo.trace-1");
    expect((await conflict.json()).error).toMatchObject({ code: "CONFLICT", requestId: "repo.trace-1", retryable: false });
    const invalid = await request.post("/api/repos", { headers: { ...headers, "idempotency-key": "x".repeat(129) }, data });
    expect(invalid.status()).toBe(400);
  });

  test("deduplicates repeated comments and rejects invalid mutation proofs", async ({ request }) => {
    requireWritableFixture();
    await login(request);
    const url = `${apiRepository}/issues/${issueNumber}/comments`;
    const body = `Idempotency live acceptance ${crypto.randomUUID()}`;
    const headers = { ...await csrfProof(request), "idempotency-key": crypto.randomUUID() };
    const first = await request.post(url, { data: { body }, headers });
    expect(first.status(), await first.text()).toBe(201);
    const second = await request.post(url, { data: { body }, headers });
    expect(second.status(), await second.text()).toBe(201);
    expect((await second.json()).data.comment.id).toBe((await first.json()).data.comment.id);
    const noProof = await request.post(url, { data: { body }, headers: { origin: headers.origin, "idempotency-key": crypto.randomUUID() } });
    expect(noProof.status()).toBe(403);
    const wrongOrigin = await request.post(url, { data: { body }, headers: { ...headers, origin: "https://other.invalid" } });
    expect(wrongOrigin.status()).toBe(403);
    const detail = await request.get(`${apiRepository}/issues/${issueNumber}`);
    expect(detail.status(), await detail.text()).toBe(200);
    const detailData = (await detail.json()).data;
    expect([...new Map([...detailData.comments, ...(detailData.recentComments ?? [])].map((comment: { id: string; body: string }) => [comment.id, comment] as const)).values()].filter((comment) => comment.body === body)).toHaveLength(1);
  });

  test("signs out, rejects private requests and signs in again", async ({ page, context }) => {
    requireRepository();
    await browserLogin(page);
    const identity = await (await context.request.get("/api/session")).json();
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("region", { name: "Recent repositories" })).toBeVisible();
    await page.getByLabel(`${identity.data.login} account`, { exact: true }).click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect((await context.request.get("/api/session")).status()).toBe(401);
    expect((await context.request.get(apiRepository)).status()).toBe(401);
    await page.goto(pageRepository);
    await expect(page).toHaveURL(/\/login$/);
    await browserLogin(page);
    const renewed = await context.request.get("/api/session");
    expect(renewed.status(), await renewed.text()).toBe(200);
    expect((await renewed.json()).data.login).toBe(identity.data.login);
  });

  test("streams a real repository event and closes the stream on logout", async ({ page, context }) => {
    requireWritableFixture();
    await browserLogin(page);
    const history = await context.request.get(`${apiRepository}/events/history?limit=200`);
    expect(history.status(), await history.text()).toBe(200);
    const snapshot = await history.json();
    const result = await page.evaluate(async ({ repository, epoch, after, number }) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12_000);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const csrf = (await (await fetch("/api/auth/csrf")).json()).data.token;
        const stream = fetch(`${repository}/events?epoch=${encodeURIComponent(epoch)}`, {
          headers: { "Last-Event-ID": after }, signal: controller.signal,
        });
        const comment = await fetch(`${repository}/issues/${number}/comments`, {
          method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({ body: `SSE live acceptance ${crypto.randomUUID()}` }),
        });
        if (comment.status !== 201) throw new Error(`SSE event injection failed with HTTP ${comment.status}.`);
        const response = await stream;
        if (response.status !== 200 || !response.body) throw new Error(`SSE failed with HTTP ${response.status}.`);
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let pending = "";
        let event: Record<string, string> | undefined;
        while (!event) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("SSE ended before the injected comment event.");
          pending += decoder.decode(chunk.value, { stream: true });
          let boundary;
          while ((boundary = pending.indexOf("\n\n")) >= 0) {
            const frame = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            if (!frame.startsWith("event: opengit.event\n")) continue;
            const data = frame.split("\n").find(line => line.startsWith("data: "))?.slice(6);
            const candidate = data ? JSON.parse(data) : undefined;
            if (candidate?.action === "comment" && candidate.number === number) event = candidate;
          }
        }
        const freshCsrf = (await (await fetch("/api/auth/csrf")).json()).data.token;
        const logout = await fetch("/api/auth/logout", { method: "POST", headers: { "x-csrf-token": freshCsrf } });
        let ended = false;
        while (!ended) ended = (await reader.read()).done;
        return { event, contentType: response.headers.get("content-type"), logout: logout.status, ended };
      } finally {
        clearTimeout(timeout);
        controller.abort();
        await reader?.cancel().catch(() => {});
      }
    }, { repository: apiRepository, epoch: snapshot.meta.epoch, after: snapshot.meta.nextAfter ?? "0", number: issueNumber });
    expect(result.contentType).toContain("text/event-stream");
    expect(result.event.action).toBe("comment");
    expect(result.event).not.toHaveProperty("detail");
    expect(BigInt(result.event.id)).toBeGreaterThan(BigInt(snapshot.meta.nextAfter ?? "0"));
    expect(result.logout).toBe(204);
    expect(result.ended).toBe(true);
    expect((await context.request.get("/api/session")).status()).toBe(401);
  });
});
