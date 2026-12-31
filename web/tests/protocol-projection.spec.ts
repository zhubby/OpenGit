/**
 * [INPUT]: 新旧服务的错误元数据、与 Go SDK 共享的整数、时间、二进制边界值和两代 Issue 字段。
 * [OUTPUT]: 读写投影一致，超过 JavaScript 安全整数范围的值保留原文。
 * [POS]: 纯 BFF 协议投影回归，真实服务调用由集成套件覆盖。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { projectAdminHealth } from "../lib/admin/data";
import { Metadata, status } from "@grpc/grpc-js";
import { OpenGitGrpcError } from "../lib/opengit/grpc";
import { requestId } from "../lib/api/errors";
import { projectEvent, projectItem, upstreamFailure } from "../lib/api/opengit";
import { projectCode, projectIssue, projectNotice } from "../lib/opengit/contracts";

test("projects both generations of assignee fields consistently after gRPC decoding", () => {
  for (const [fields, expected] of [
    [{ assignee: "alice" }, ["alice"]],
    [{ assignee: "alice", assignees: [] }, ["alice"]],
    [{ assignees: ["bob", "alice"], assignee: "" }, ["bob", "alice"]],
    [{ assignee: "", assignees: [] }, []],
  ] as const) {
    const input = { ...fields, number: "9007199254740993", version: "9223372036854775807", kind: "issue" };
    const issue = projectIssue(input);
    expect(issue.assignees).toEqual(expected);
    expect(projectItem(input)).toMatchObject({ ...issue, assignee: expected[0] ?? "", attachments: [] });
  }
});

test("preserves 64-bit counters, event ids and Unix seconds in JSON", () => {
  const event = { id: "9007199254740993", number: "9223372036854775807", created: "1700000000" };
  expect(projectEvent(event)).toMatchObject(event);
  expect(projectNotice({ event }).event).toMatchObject(event);
  const health = projectAdminHealth({ bytes: "9223372036854775807" }, { freeBytes: "18446744073709551615" });
  expect(JSON.parse(JSON.stringify(health))).toMatchObject({ storedBytes: "9223372036854775807", freeBytes: "18446744073709551615" });
  expect(() => projectAdminHealth({ bytes: "9223372036854775808" }, {})).toThrow();
  expect(() => projectAdminHealth({}, { freeBytes: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
  expect(() => projectEvent({ ...event, id: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
});

test("projects binary code from gRPC and ProtoJSON to one Base64 representation", () => {
  const bytes = Uint8Array.of(0, 255, 128, 1);
  for (const data of [bytes, Buffer.from(bytes), "AP+AAQ==", "AP-AAQ"]) {
    expect(projectCode({ data, truncated: true })).toMatchObject({ dataBase64: "AP+AAQ==", truncated: true });
  }
});

test("maps status codes from older servers without guessing retryability from error text", async () => {
  const request = new Request("https://example.invalid", { headers: { "x-request-id": "invalid id" } });
  const trace = requestId(request);
  expect(trace).not.toBe("invalid id");
  for (const [grpc, http, code, retryable] of [
    [status.UNAUTHENTICATED, 401, "UNAUTHORIZED", false],
    [status.PERMISSION_DENIED, 403, "FORBIDDEN", false],
    [status.NOT_FOUND, 404, "NOT_FOUND", false],
    [status.INVALID_ARGUMENT, 400, "BAD_REQUEST", false],
    [status.ALREADY_EXISTS, 409, "CONFLICT", false],
    [status.ABORTED, 409, "CONFLICT", false],
    [status.OUT_OF_RANGE, 409, "CONFLICT", false],
    [status.FAILED_PRECONDITION, 412, "PRECONDITION_FAILED", false],
    [status.RESOURCE_EXHAUSTED, 429, "UPSTREAM_UNAVAILABLE", true],
    [status.UNAVAILABLE, 503, "UPSTREAM_UNAVAILABLE", true],
    [status.DEADLINE_EXCEEDED, 504, "UPSTREAM_UNAVAILABLE", true],
    [status.UNIMPLEMENTED, 501, "UPSTREAM_NOT_IMPLEMENTED", false],
    [status.INTERNAL, 502, "UPSTREAM_UNAVAILABLE", false],
  ] as const) {
    const response = upstreamFailure(request, new OpenGitGrpcError(grpc, "private detail"));
    expect(response.status).toBe(http);
    expect(response.headers.get("x-request-id")).toBe(trace);
    const { error } = await response.json();
    expect(error).toMatchObject({ requestId: trace, code, retryable });
    expect(error.resyncRequired).toBe(grpc === status.OUT_OF_RANGE ? true : undefined);
    expect(error.message).not.toContain("private detail");
  }
});

test("accepts only safe trace IDs and restricts retries to transient errors", async () => {
  const request = new Request("https://example.invalid", { headers: { "x-request-id": "local.trace" } });
  const metadata = new Metadata();
  metadata.set("x-request-id", "core.trace");
  metadata.set("x-opengit-retryable", "false");
  const response = upstreamFailure(request, new OpenGitGrpcError(status.UNAVAILABLE, "", metadata));
  expect(response.headers.get("x-request-id")).toBe("core.trace");
  expect((await response.json()).error).toMatchObject({ requestId: "core.trace", retryable: false });
  metadata.set("x-request-id", "invalid id");
  metadata.set("x-opengit-retryable", "true");
  const conflict = upstreamFailure(request, new OpenGitGrpcError(status.ABORTED, "", metadata));
  expect((await conflict.json()).error).toMatchObject({ requestId: "local.trace", retryable: false });
});
