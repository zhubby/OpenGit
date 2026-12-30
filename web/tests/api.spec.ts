/**
 * [INPUT]: 本地 Web BFF Route Handler 和默认未配置的 OpenGit upstream。
 * [OUTPUT]: BFF 安全边界、统一搜索结果的短链接和 P2-1a 相关性排序断言。
 * [POS]: P0 BFF 负向验收，不替代真实 gRPC 集成测试。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { expect, test } from "@playwright/test";

test.describe("BFF security boundary", () => {
  test("liveness is independent of the configured upstream", async ({ request }) => {
    const response = await request.get("/api/live");
    expect(response.status()).toBe(200);
    expect((await response.json()).data).toEqual({ live: true });
    expect(response.headers()["cache-control"]).toContain("no-store");
  });

  test("readiness reports missing private configuration without exposing details", async ({ request }) => {
    const response = await request.get("/api/ready");
    expect(response.status()).toBe(503);
    const payload = await response.json();
    expect(payload.error.code).toBe("CONFIG_MISSING");
    expect(payload.error.message).toBe("Web readiness is unavailable.");
    expect(response.headers()["retry-after"]).toBeUndefined();
  });

  test("health returns a sanitized configuration failure", async ({ request }) => {
    const response = await request.get("/api/health");
    expect([501, 503]).toContain(response.status());
    const payload = await response.json();
    expect(payload.error.code).toMatch(/CONFIG_MISSING|UPSTREAM_NOT_IMPLEMENTED/);
    expect(payload.error.message).not.toMatch(/database|sqlite|target|token/i);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["x-request-id"]).toBeTruthy();
  });

  test("code search exposes fixture hits and validates pagination", async ({ request }) => {
    const response = await request.get("/api/search?query=stream&repo=alice%2Fdemo&limit=2");
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.data.hits).toHaveLength(2);
    expect(payload.data.next).toBe("2");
    expect(payload.data.hits[0]).toMatchObject({ repo: "alice/demo", path: "crates/core/src/activity.rs", line: "2" });
    const invalid = await request.get("/api/search?query=stream&limit=0");
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).error.code).toBe("BAD_REQUEST");
  });

  test("unified fixture search returns typed resources and validates kinds", async ({ request }) => {
    const response = await request.get("/api/search?query=event&kind=repository&kind=issue&kind=merge_request&limit=20");
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.data.results.length).toBeGreaterThan(0);
    expect(payload.data.results.every((item: { kind: string; href: string }) => ["repository", "issue", "merge_request"].includes(item.kind) && item.href.startsWith("/"))).toBeTruthy();
    expect(payload.data.results.every((item: { score?: number }) => typeof item.score === "number" && item.score >= 0)).toBeTruthy();
    const scores = payload.data.results.map((item: { score: number }) => item.score);
    expect(scores).toEqual([...scores].sort((left, right) => right - left));
    const invalid = await request.get("/api/search?query=event&kind=secret");
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).error.code).toBe("BAD_REQUEST");
    const knowledge = await request.get("/api/search?query=needle&kind=wiki");
    expect(knowledge.status()).toBe(200);
    const removed = await request.get("/api/search?query=needle&kind=snippet");
    expect(removed.status()).toBe(400);
    expect((await knowledge.json()).data.results).toEqual([]);
  });

  test("global fixture search returns organizations and users", async ({ request }) => {
    const response = await request.get("/api/search?query=infra&kind=organization&kind=user&limit=20");
    expect(response.status()).toBe(200);
    const results = (await response.json()).data.results as Array<{ kind: string; title: string; href: string }>;
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "organization", href: "/infra" }),
    ]));
    const userSearch = await request.get("/api/search?query=alice&kind=user&limit=20");
    expect((await userSearch.json()).data.results).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "user", href: "/alice" })]));
  });

  test("search query syntax applies phrases and exclusions consistently", async ({ request }) => {
    const phrase = await request.get('/api/search?query=stream%20%22last%20received%22&repo=alice%2Fdemo&limit=20');
    expect(phrase.status()).toBe(200);
    const phrasePayload = await phrase.json();
    expect(phrasePayload.data.hits.length).toBeGreaterThan(0);
    expect(phrasePayload.data.hits.every((hit: { snippet: string }) => hit.snippet.toLowerCase().includes("stream") && hit.snippet.toLowerCase().includes("last received"))).toBeTruthy();

    const excluded = await request.get('/api/search?query=stream%20-legacy&repo=alice%2Fdemo&limit=20');
    expect(excluded.status()).toBe(200);
    const excludedPayload = await excluded.json();
    expect(excludedPayload.data.hits.every((hit: { snippet: string }) => !hit.snippet.toLowerCase().includes("legacy"))).toBeTruthy();

    const unclosed = await request.get('/api/search?query=%22stream');
    expect(unclosed.status()).toBe(400);
    expect((await unclosed.json()).error.code).toBe("BAD_REQUEST");

    const onlyExcluded = await request.get('/api/search?query=-legacy');
    expect(onlyExcluded.status()).toBe(400);
    expect((await onlyExcluded.json()).error.code).toBe("BAD_REQUEST");
  });

  test("fixture saved resource searches round-trip and can be removed", async ({ request }) => {
    const name = `api-${Date.now()}`;
    const csrf = await request.get("/api/auth/csrf");
    const token = (await csrf.json()).data.token as string;
    const headers = { "x-csrf-token": token, origin: new URL(csrf.url()).origin };
    const saved = await request.post("/api/search/saved", {
      data: { name, resources: { query: "event", kinds: ["repository", "issue"], repos: ["alice/demo"], revision: "", path: "" } },
      headers,
    });
    expect(saved.status()).toBe(201);
    expect((await saved.json()).data.search.resources.query).toBe("event");
    const listed = await request.get("/api/search/saved");
    expect(listed.status()).toBe(200);
    expect((await listed.json()).data.searches.some((item: { name: string }) => item.name === name)).toBeTruthy();
    const run = await request.post(`/api/search/saved/${encodeURIComponent(name)}/run`, { data: { limit: 20 } });
    expect(run.status()).toBe(200);
    expect((await run.json()).data.results.length).toBeGreaterThan(0);
    const removed = await request.delete(`/api/search/saved/${encodeURIComponent(name)}`, { headers });
    expect(removed.status()).toBe(200);
    expect((await request.get(`/api/search/saved/${encodeURIComponent(name)}`)).status()).toBe(404);
  });

  test("csrf bootstrap sets a non-HttpOnly token and session is denied", async ({ page }) => {
    const csrf = await page.request.get("/api/auth/csrf");
    expect(csrf.ok()).toBeTruthy();
    const body = await csrf.json();
    expect(body.data.token).toMatch(/^[0-9a-f-]{68}$/);
    const csrfCookie = (await page.context().cookies()).find(cookie => cookie.name === "opengit_csrf");
    expect(csrfCookie?.httpOnly).toBeFalsy();

    const session = await page.request.get("/api/session");
    expect(session.status()).toBe(401);
    expect((await session.json()).error.code).toBe("UNAUTHORIZED");
  });

  test("logout rejects missing CSRF proof", async ({ request }) => {
    const bootstrap = await request.get("/api/auth/csrf");
    const response = await request.post("/api/auth/logout", { headers: { origin: new URL(bootstrap.url()).origin } });
    expect(response.status()).toBe(403);
    expect((await response.json()).error.code).toBe("CSRF_REQUIRED");
  });

  test("token exchange never reports success without a configured upstream", async ({ page }) => {
    const csrf = await page.request.get("/api/auth/csrf");
    const { data } = await csrf.json();
    const response = await page.request.post("/api/auth/session", {
      data: { token: "demo-token" },
      headers: { "x-csrf-token": data.token, origin: new URL(csrf.url()).origin },
    });
    expect([501, 503]).toContain(response.status());
    expect((await response.json()).error.code).toMatch(/CONFIG_MISSING|UPSTREAM_NOT_IMPLEMENTED/);
  });
});
