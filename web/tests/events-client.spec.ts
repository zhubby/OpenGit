/**
 * [INPUT]: 分块 UTF-8 SSE、公开事件、队列容量与通知分页边界。
 * [OUTPUT]: 中文跨块解析、int64 精度、队列项数/字节上限、仓库与导入通知混合分页和目标回归。
 * [POS]: 不依赖真实实例的客户端协议测试，与真实恢复验收分别运行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { EventFrameParser, publicClientEvent } from "../lib/events-client";
import { inboxPage, notificationCursor, notificationFromImport, notificationPath, type NotificationRecord } from "../lib/notifications";
import { BoundedEventQueue, MAX_QUEUE_BYTES, MAX_QUEUE_ITEMS } from "../lib/events";

const event = { id: "9007199254740993", repo: "repo-id", actor: "中文用户", action: "comment", number: "1", created: "1" };

test("enforces independent queue item and byte limits and releases capacity", () => {
  const queue = new BoundedEventQueue<string>();
  for (let index = 0; index < MAX_QUEUE_ITEMS; index++) expect(queue.push(String(index), 1)).toBe(true);
  expect(queue.push("excess", 1)).toBe(false);
  expect(queue.length).toBe(MAX_QUEUE_ITEMS);
  expect(queue.shift()).toBe("0");
  expect(queue.push("replacement", 1)).toBe(true);
  queue.clear();
  expect(queue.length).toBe(0);
  expect(queue.sizeBytes).toBe(0);
  expect(queue.push("whole-byte-budget", MAX_QUEUE_BYTES)).toBe(true);
  expect(queue.push("one-byte-over", 1)).toBe(false);
  expect(queue.sizeBytes).toBe(MAX_QUEUE_BYTES);
  expect(queue.shift()).toBe("whole-byte-budget");
  expect(queue.push("available-again", 1)).toBe(true);
  for (const invalid of [-1, 1.5, NaN, Infinity]) expect(queue.push("invalid", invalid)).toBe(false);
  expect(queue.sizeBytes).toBe(1);
});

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
  const items: NotificationRecord[] = Array.from({ length: 50 }, (_, index) => ({ id: String(index + 1), text: "notice", time: "", unread: true, href: "/notifications" }));
  expect(notificationCursor(items, "0", "50")).toBe("50");
  expect(notificationCursor(items.slice(0, 5), "0", "5")).toBeNull();
  expect(() => notificationCursor(items, "1", "50")).toThrow("did not advance");
  expect(() => notificationCursor(items, "0", "49")).toThrow("invalid continuation");
  expect(() => notificationCursor([{ ...items[0], id: "00" }], "0")).toThrow("did not advance");
});

const result = { id: "import:1", job: "a".repeat(32), state: "done", owner: "new", name: "import", read: false, updated: 1000 } as const;

test("links import outcomes to the canonical repository, recovery action or new import", () => {
  expect(notificationFromImport(result)).toMatchObject({ href: "/~new/import", text: "new/import", unread: true });
  for (const state of ["failed", "unknown"] as const) {
    expect(notificationFromImport({ ...result, state, read: true })).toMatchObject({ href: "/new/import?job=" + result.job, unread: false });
  }
  for (const state of ["cancelled", "conflict"] as const) {
    expect(notificationFromImport({ ...result, state }).href).toBe("/new/import");
  }
});

test("continues from import pages to repository events without duplicating or losing records", () => {
  const imports = Array.from({ length: 51 }, (_, index) => ({ ...result, id: "import:" + (51 - index) }));
  const notices = Array.from({ length: 55 }, (_, index) => ({ event: { ...event, id: String(index + 1) }, read: false }));
  const notifications = notices.slice(0, 50);
  const first = inboxPage({ imports: imports.slice(0, 50), moreImports: true, notifications }, "0", "50");
  expect(first.nextAfter).toBe("import:2");
  expect(notificationPath(first.nextAfter!, true)).toBe("/api/notifications?after=0&limit=50&unread=true&beforeImport=2");
  const second = inboxPage({ imports: imports.slice(50), notifications }, first.nextAfter!, "50");
  expect(second.nextAfter).toBe("49");
  expect(notificationPath(second.nextAfter!, true)).toBe("/api/notifications?after=49&limit=50&unread=true");
  const third = inboxPage({ notifications: notices.slice(49) }, second.nextAfter!, "55");
  expect(third.nextAfter).toBeUndefined();
  expect([...first.items, ...second.items, ...third.items].map(item => item.id))
    .toEqual([...imports.map(item => item.id), ...notices.map(item => item.event.id)]);
  expect(() => inboxPage({ imports: [result, result], notifications: [] }, "0")).toThrow("Invalid import");
  expect(() => inboxPage({ imports: [result], notifications: [] }, result.id)).toThrow("Invalid import");
  expect(() => inboxPage({ imports: [result], notifications: [] }, "42")).toThrow("Invalid import");
});
