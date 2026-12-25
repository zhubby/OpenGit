/**
 * [INPUT]: 本地 Web BFF Route Handler 和默认未配置的 OpenGit upstream。
 * [OUTPUT]: 存活/就绪、健康、CSRF、会话和令牌交换的安全边界断言。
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
    const invalid = await request.get("/api/search?query=event&kind=secret");
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).error.code).toBe("BAD_REQUEST");
    const knowledge = await request.get("/api/search?query=needle&kind=wiki&kind=snippet");
    expect(knowledge.status()).toBe(200);
    expect((await knowledge.json()).data.results).toEqual([]);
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
