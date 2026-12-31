/**
 * [INPUT]: 受控 HTTP 错误、异常响应、CSRF 失败和写入中断。
 * [OUTPUT]: 验证状态分类、追踪、退避与单次发送边界。
 * [POS]: 与真实 TLS 验收分开的浏览器请求单元回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { browserWrite, readFailure } from "../lib/api/browser-write";

test("projects retry, trace and uncertainty without exposing upstream details", async () => {
  for (const status of [400,401,403,404,409,412,413,422,429,501,502,503,504]) {
    const failure = await readFailure(Response.json({ error: {
      requestId: "body", retryable: true, code: "CONFLICT", message: "sensitive", resyncRequired: true,
    } }, { status, headers: { "x-request-id": "core.trace_1-2" } }), true);
    expect(failure).toMatchObject({
      status, requestId: "core.trace_1-2", code: "CONFLICT", retryable: [429,503,504].includes(status),
      resyncRequired: status === 409, uncertain: [502,503,504].includes(status),
      kind: [400,413,422].includes(status) ? "invalid" : [401,403,404].includes(status) ? "forbidden"
        : [409,412].includes(status) ? "conflict" : "unavailable",
    });
    expect(JSON.stringify(failure)).not.toContain("sensitive");
  }
});
test("ignores malformed IDs, invalid JSON and untrusted diagnostic text", async () => {
  for (const requestId of ["", "x".repeat(97), "not valid", undefined]) {
    const error = await readFailure(Response.json({ error: { requestId, code: "raw detail", retryable: false } },
      { status: 503, headers: { "x-request-id": "unsafe value" } }));
    expect(error).toMatchObject({ retryable: false, uncertain: false, code: undefined, requestId: undefined });
  }
  const error = await readFailure(new Response("<html>proxy error</html>", { status: 502 }));
  expect(error).toMatchObject({ status: 502, requestId: undefined, uncertain: false });
  const now = Date.now();
  const delayed = await readFailure(Response.json({ error: { requestId: "body.id" } }, { status: 429, headers: { "retry-after": "5" } }));
  expect(delayed.retryAt).toBeGreaterThanOrEqual(now + 5000);
  expect(delayed.requestId).toBe("body.id");
  const deadline = new Date(now + 10000).toUTCString();
  expect((await readFailure(new Response(null, { status: 503, headers: { "retry-after": deadline } }))).retryAt).toBe(Date.parse(deadline));
});
test("never sends a write after CSRF failure and never replays it on an unknown result", async () => {
  const original = globalThis.fetch;
  try {
    for (const outcome of ["csrf", "offline", "malformed", "empty"]) {
      const calls: string[] = [];
      globalThis.fetch = async (path, init) => {
        calls.push(String(path));
        if (path === "/api/auth/csrf") return outcome === "csrf" ? new Response(null, { status: 503 }) : Response.json({ data: { token: "proof" } });
        expect(init?.method).toBe("PATCH");
        if (outcome === "offline") throw new TypeError("network");
        return outcome === "empty" ? new Response(null, { status: 204 }) : new Response("invalid");
      };
      const result = browserWrite("/write", "PATCH", {});
      if (outcome === "empty") expect(await result).toBeUndefined();
      else await expect(result).rejects.toMatchObject({ uncertain: outcome !== "csrf" });
      expect(calls).toEqual(outcome === "csrf" ? ["/api/auth/csrf"] : ["/api/auth/csrf", "/write"]);
    }
  } finally { globalThis.fetch = original; }
});
