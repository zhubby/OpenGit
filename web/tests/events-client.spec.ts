/**
 * [INPUT]: 分块 UTF-8 SSE、公开事件与通知分页边界。
 * [OUTPUT]: 中文跨块解析、int64 字符串精度和通知游标严格递增回归。
 * [POS]: 不依赖真实实例的客户端协议测试，与真实恢复验收分别运行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { EventFrameParser, publicClientEvent } from "../lib/events-client";
import { notificationCursor, type WorkspaceNotification } from "../lib/notifications";

const event = { id: "9007199254740993", repo: "repo-id", actor: "中文用户", action: "comment", number: "1", created: "1" };

test("preserves split UTF-8, heartbeat, CRLF and event identity", () => {
  const parser = new EventFrameParser();
  const bytes = new TextEncoder().encode(`: heartbeat\r\n\r\nevent: opengit.event\r\nid: ${event.id}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`);
  const frames = Array.from(bytes).flatMap(byte => parser.push(Uint8Array.of(byte)));
  expect(frames).toEqual([{ name: "opengit.event", id: event.id, data: event }]);
  expect(parser.push(new TextEncoder().encode('event: access_revoked\ndata: {"retryable":false}\n\n'))).toEqual([{ name: "access_revoked", data: { retryable: false } }]);
});

test("keeps exact int64 strings and discards fields outside the public event contract", () => {
  expect(publicClientEvent({ ...event, detail: "private" })).toEqual(event);
  expect(publicClientEvent({ ...event, id: "9223372036854775807" })?.id).toBe("9223372036854775807");
  for (const id of ["9223372036854775808", "-1", "01", "1e3", "1.5", 1]) expect(publicClientEvent({ ...event, id })).toBeNull();
  const parser = new EventFrameParser();
  expect(() => parser.push(new TextEncoder().encode("x".repeat(512 * 1024 + 1)))).toThrow("Event frame exceeds");
});

test("requires a strictly advancing notification cursor across full pages", () => {
  const items: WorkspaceNotification[] = Array.from({ length: 50 }, (_, index) => ({ id: String(index + 1), text: "notice", time: "", unread: true, href: "/notifications" }));
  expect(notificationCursor(items, "0", "50")).toBe("50");
  expect(notificationCursor(items.slice(0, 5), "0", "5")).toBeNull();
  expect(() => notificationCursor(items, "1", "50")).toThrow("did not advance");
  expect(() => notificationCursor(items, "0", "49")).toThrow("invalid continuation");
  expect(() => notificationCursor([{ ...items[0], id: "00" }], "0")).toThrow("did not advance");
});
