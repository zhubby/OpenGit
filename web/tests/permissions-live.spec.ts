/**
 * [INPUT]: 隔离 TLS OpenGit、四种真实身份、两个私有仓库与临时授权控制入口。
 * [OUTPUT]: 匿名、reader、writer、仓库管理员和实例管理员的真实权限矩阵。
 * [POS]: 仅在显式扩展验收中运行，角色变化结束后恢复，保留既有用户会话验证撤权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext } from "@playwright/test";

type Actor = "owner" | "reader" | "writer" | "outsider";
const repository = process.env.OPENGIT_TEST_REPO ?? "";
const secondRepository = process.env.OPENGIT_TEST_SECOND_REPO ?? "";
const controlOrigin = process.env.OPENGIT_TEST_CONTROL_URL ?? "";
const required = process.env.OPENGIT_TEST_REQUIRE_EXTENDED === "1";
const allowWrites = process.env.OPENGIT_TEST_ALLOW_WRITES === "1";
const baseURL = process.env.OPENGIT_TEST_URL;
const issueNumber = process.env.OPENGIT_TEST_ISSUE_NUMBER ?? "1";
const mainRef = process.env.OPENGIT_TEST_MAIN_REF ?? "main";
const tokenNames = {
  owner: "OPENGIT_TEST_TOKEN",
  reader: "OPENGIT_TEST_READER_TOKEN",
  writer: "OPENGIT_TEST_WRITER_TOKEN",
  outsider: "OPENGIT_TEST_OUTSIDER_TOKEN",
};
const tokens = Object.fromEntries(Object.entries(tokenNames).map(([actor, name]) => {
  const file = process.env[`${name}_FILE`]?.trim();
  return [actor, file ? readFileSync(file, "utf8").trim() : process.env[name]?.trim()];
})) as Record<Actor, string | undefined>;
const validRepository = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
const configured = Boolean(baseURL && process.env.OPENGIT_GRPC_TARGET && validRepository(repository) && validRepository(secondRepository) && controlOrigin && Object.values(tokens).every(Boolean) && allowWrites);
if (required && !configured) throw new Error("Extended permission acceptance requires all four temporary identities, two repositories, a local control endpoint and explicit write permission.");
const apiRepository = `/api/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
const apiSecondRepository = `/api/repos/${secondRepository.split("/").map(encodeURIComponent).join("/")}`;
const issuePath = `${apiRepository}/issues/${issueNumber}`;

async function csrf(request: APIRequestContext) {
  const response = await request.get("/api/auth/csrf");
  expect(response.status()).toBe(200);
  const body = await response.json();
  return { "x-csrf-token": body.data.token as string, origin: new URL(response.url()).origin };
}

async function login(request: APIRequestContext, actor: Actor) {
  const response = await request.post("/api/auth/session", { data: { token: tokens[actor] }, headers: await csrf(request) });
  expect(response.status()).toBe(200);
  const body = await response.json();
  for (const token of Object.values(tokens)) if (token) expect(JSON.stringify(body).includes(token)).toBe(false);
  expect(body.data.login).toBe(actor === "owner" ? "alice" : actor);
  return body.data as { login: string; admin: boolean };
}

async function asActor(browser: Browser, actor: Actor, action: (context: BrowserContext, identity: { login: string; admin: boolean }) => Promise<void>) {
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  try { await action(context, await login(context.request, actor)); }
  finally { await context.close(); }
}

async function grant(loginName: string, role: "read" | "write" | "admin" | "remove", repo = repository) {
  const response = await fetch(`${controlOrigin}/grant`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login: loginName, role, repo }),
  });
  expect(response.status).toBe(200);
}

async function denied(response: APIResponse, status: 401 | 403 | 404) {
  expect(response.status()).toBe(status);
  const body = await response.json();
  expect(body.error.code).toBe({ 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND" }[status]);
  expect(body).not.toHaveProperty("data");
  expect(body).not.toHaveProperty("detail");
  const text = JSON.stringify(body);
  expect(text).not.toContain("Live P0 acceptance");
  expect(text).not.toContain("main branch content");
  for (const token of Object.values(tokens)) if (token) expect(text.includes(token)).toBe(false);
}

async function readRepository(request: APIRequestContext, role: string) {
  const detail = await request.get(apiRepository);
  expect(detail.status()).toBe(200);
  const body = await detail.json();
  expect(body.data.repository.role).toBe(role);
  expect(body.data.repository.owner).toBe("alice");
  const paths = [
    `${apiRepository}/code?${new URLSearchParams({ action: "file", revision: mainRef, path: "README.md" })}`,
    `${apiRepository}/issues`, issuePath, `${apiRepository}/events/history`,
  ];
  for (const path of paths) expect((await request.get(path)).status(), path).toBe(200);
  const archive = await request.get(`${apiRepository}/archive?ref=${encodeURIComponent(mainRef)}`);
  expect(archive.status()).toBe(200);
  expect(archive.headers()["content-type"]).toContain("application/x-tar");
  expect((await archive.body()).byteLength).toBeGreaterThan(0);
  const absentArchive = await request.get(`${apiRepository}/archive?ref=missing-live-acceptance-branch`);
  expect(absentArchive.status()).toBe(404);
  expect((await absentArchive.json()).error.code).toBe("NOT_FOUND");
  expect((await request.get(`${apiRepository}/archive?ref=main&ref=main`)).status()).toBe(400);
}

async function createIssue(request: APIRequestContext, extra: Record<string, unknown> = {}) {
  return request.post(`${apiRepository}/issues`, {
    headers: { ...await csrf(request), "idempotency-key": crypto.randomUUID() },
    data: { title: `Permission acceptance ${crypto.randomUUID()}`, body: "Disposable role matrix issue.", ...extra },
  });
}

test.describe("real OpenGit permission matrix", () => {
  test.use({ ignoreHTTPSErrors: process.env.OPENGIT_TEST_HTTPS === "true" });
  test.skip(!configured, "Extended live acceptance requires temporary identities and the isolated control endpoint.");
  test.beforeEach(() => { test.skip(test.info().project.name !== "desktop", "Live role changes run once in the desktop project."); });

  test("denies anonymous access across private repository resources", async ({ request }) => {
    for (const path of ["/api/repos", apiRepository, `${apiRepository}/code?action=refs`, `${apiRepository}/archive?ref=${encodeURIComponent(mainRef)}`, `${apiRepository}/issues`, issuePath, `${apiRepository}/events/history`, `${apiRepository}/events`, "/api/notifications"]) {
      await denied(await request.get(path), 401);
    }
  });

  test("lets a reader browse actual private code, archives and issue pages", async ({ browser }) => {
    await asActor(browser, "reader", async (context, identity) => {
      expect(identity.admin).toBe(false);
      await readRepository(context.request, "1");
      const page = await context.newPage();
      expect((await page.goto(`/repos/${repository}/tree`))?.status()).toBe(200);
      await expect(page.getByRole("navigation", { name: "Repository ref" })).toBeVisible();
      expect((await page.goto(`/repos/${repository}/issues/${issueNumber}`))?.status()).toBe(200);
      await expect(page.getByLabel("Comment on issue")).toBeVisible();
    });
  });

  test("hides private data and streams from an authenticated outsider", async ({ browser }) => {
    await asActor(browser, "outsider", async (context, identity) => {
      expect(identity.admin).toBe(false);
      const list = await context.request.get("/api/repos");
      expect(list.status()).toBe(200);
      expect((await list.json()).data.repositories).toEqual([]);
      for (const path of [apiRepository, `${apiRepository}/code?${new URLSearchParams({ action: "file", revision: mainRef, path: "README.md" })}`, `${apiRepository}/archive?ref=${encodeURIComponent(mainRef)}`, `${apiRepository}/issues`, issuePath, `${apiRepository}/events/history`, `${apiRepository}/events`]) {
        await denied(await context.request.get(path), 404);
      }
      const headers = { ...await csrf(context.request), "idempotency-key": crypto.randomUUID() };
      await denied(await context.request.post(`${issuePath}/comments`, { headers, data: { body: "Forbidden outsider comment" } }), 404);
      const page = await context.newPage();
      expect((await page.goto(`/repos/${repository}`))?.status()).toBe(404);
      await expect(page.getByText("Real upstream integration fixture.", { exact: false })).toHaveCount(0);
    });
  });

  test("allows reader collaboration while refusing privileged issue changes", async ({ browser }) => {
    await asActor(browser, "reader", async ({ request }) => {
      const created = await createIssue(request);
      expect(created.status()).toBe(201);
      const ownIssue = (await created.json()).data.item;
      expect(ownIssue.author).toBe("reader");
      const comment = await request.post(`${issuePath}/comments`, {
        headers: { ...await csrf(request), "idempotency-key": crypto.randomUUID() }, data: { body: `Reader collaboration ${crypto.randomUUID()}` },
      });
      expect(comment.status()).toBe(201);
      expect((await comment.json()).data.comment.author).toBe("reader");
      const detail = (await (await request.get(issuePath)).json()).data.item;
      const headers = await csrf(request);
      await denied(await request.patch(issuePath, { headers, data: { version: detail.version, title: "Reader must not change an owner's issue" } }), 403);
      await denied(await createIssue(request, { labels: ["privileged-label"] }), 403);
      const ownPath = `${apiRepository}/issues/${ownIssue.number}`;
      await denied(await request.patch(ownPath, { headers: await csrf(request), data: { version: ownIssue.version, labels: ["privileged-label"] } }), 403);
      const closed = await request.patch(ownPath, { headers: await csrf(request), data: { version: ownIssue.version, state: "closed" } });
      expect(closed.status()).toBe(200);
      expect((await closed.json()).data.item.state).toBe("closed");
    });
  });

  test("lets a writer triage another author's issue without instance administration", async ({ browser }) => {
    await asActor(browser, "writer", async ({ request }, identity) => {
      expect(identity.admin).toBe(false);
      await readRepository(request, "3");
      const original = (await (await request.get(issuePath)).json()).data.item;
      const headers = await csrf(request);
      try {
        const closed = await request.patch(issuePath, { headers, data: { version: original.version, state: "closed" } });
        expect(closed.status()).toBe(200);
        const updated = (await closed.json()).data.item;
        expect(updated.state).toBe("closed");
        expect(updated.author).toBe(original.author);
        expect(BigInt(updated.version)).toBeGreaterThan(BigInt(original.version));
      } finally {
        const current = (await (await request.get(issuePath)).json()).data.item;
        const restored = await request.patch(issuePath, { headers, data: { version: current.version, state: original.state } });
        expect(restored.status()).toBe(200);
      }
      await denied(await request.get(apiSecondRepository), 404);
    });
  });

  test("separates repository administrator grants from the instance administrator flag", async ({ browser }) => {
    await asActor(browser, "owner", async ({ request }, identity) => {
      expect(identity.admin).toBe(true);
      await readRepository(request, "5");
    });
    await grant("outsider", "admin");
    try {
      await asActor(browser, "outsider", async ({ request }, identity) => {
        expect(identity.admin).toBe(false);
        await readRepository(request, "5");
        const created = await createIssue(request, { assignees: ["reader"] });
        expect(created.status()).toBe(201);
        await denied(await request.get(apiSecondRepository), 404);
      });
    } finally { await grant("outsider", "remove"); }
  });

  test("enforces grant changes on existing sessions and keeps other repositories accessible", async ({ browser }) => {
    await asActor(browser, "reader", async ({ request }) => {
      const second = await request.get(apiSecondRepository);
      expect(second.status()).toBe(200);
      await readRepository(request, "1");
      await grant("reader", "remove");
      try {
        for (const path of [apiRepository, `${apiRepository}/code?action=refs`, `${apiRepository}/archive?ref=${encodeURIComponent(mainRef)}`, `${apiRepository}/issues`, `${apiRepository}/events/history`, `${apiRepository}/events`]) {
          await denied(await request.get(path), 404);
        }
        expect((await request.get("/api/session")).status()).toBe(200);
        expect((await request.get(apiSecondRepository)).status()).toBe(200);
        const listed = (await (await request.get("/api/repos")).json()).data.repositories as Array<{ owner: string; name: string }>;
        expect(listed.some(item => `${item.owner}/${item.name}` === repository)).toBe(false);
        expect(listed.some(item => `${item.owner}/${item.name}` === secondRepository)).toBe(true);
      } finally { await grant("reader", "read"); }
      expect((await request.get(apiRepository)).status()).toBe(200);
    });
  });
});
