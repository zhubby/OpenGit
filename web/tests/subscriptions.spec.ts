/**
 * [INPUT]: 可控的 gRPC 数据源、会话、仓库与十进制游标。
 * [OUTPUT]: 验证动态升降额、进程级上游与读者总量、同会话多仓共享、追平后复用和异常释放。
 * [POS]: Web 进程内事件分发边界，实际 TLS 连接另由 SSE 恢复套件覆盖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { EventEmitter } from "node:events";
import type { ClientReadableStream } from "@grpc/grpc-js";
import { expect, test } from "@playwright/test";
import { defaultSystemSettings } from "../lib/admin/settings";
import { eventStreamLimits, joinSubscription } from "../lib/events/subscriptions";

function fixture() {
  const limits = defaultSystemSettings();
  const sources: Array<EventEmitter & { cancelled: number }> = [];
  const received: string[] = [];
  const releases: Array<() => void> = [];
  const join = (sessionId: string, repoId: string, after = "0", epoch = "a") => {
    const leave = joinSubscription({ sessionId, repoId, epoch, after }, limits, () => {
      const source = Object.assign(new EventEmitter(), {
        cancelled: 0,
        cancel() { this.cancelled++; },
      });
      sources.push(source);
      return source as unknown as ClientReadableStream<Record<string, unknown>>;
    }, {
      data: event => received.push(event.id),
      end: () => received.push("end"),
    });
    if (leave) releases.push(leave);
    return leave;
  };
  return { join, limits, sources, received, close: () => releases.forEach(release => release()) };
}

test("allows one session to use 64 sources and shares at capacity until 256 readers", () => {
  const { join, sources, close } = fixture();
  try {
    const first = join("A", "repo");
    for (let index = 1; index < 64; index++) expect(join("A", String(index))).toBeDefined();
    expect(join("A", "extra")).toBeUndefined();
    expect(join("B", "repo")).toBeUndefined();
    expect(join("A", "repo", "1")).toBeUndefined();
    for (let index = 64; index < 256; index++) expect(join("A", "repo")).toBeDefined();
    expect(join("A", "repo")).toBeUndefined();
    first!();
    first!();
    expect(sources[0].cancelled).toBe(0);
    expect(join("A", "repo")).toBeDefined();
    expect(join("A", "repo")).toBeUndefined();
    expect(sources).toHaveLength(64);
    sources[1].emit("end");
    expect(join("B", "repo")).toBeDefined();
    expect(sources).toHaveLength(65);
    expect(join("B", "repo")).toBeUndefined();
  } finally { close(); }
  expect(sources.every((source, index) => source.cancelled === (index === 1 ? 0 : 1))).toBe(true);
});

test("reuses an independent replay once it catches up and releases all readers on error", () => {
  const { join, sources, received, close } = fixture();
  try {
    const replay = join("A", "repo", "1");
    sources[0].emit("data", { id: "2", repo: "repo", epoch: "a" });
    for (let index = 1; index < 256; index++) expect(join("A", "repo", "2")).toBeDefined();
    expect(join("B", "other")).toBeUndefined();
    expect(sources).toHaveLength(1);
    sources[0].emit("error", new Error("closed"));
    expect(received.filter(id => id === "end")).toHaveLength(256);
    replay!();
    expect(join("B", "other")).toBeDefined();
    expect(sources).toHaveLength(2);
  } finally { close(); }
});

test("only joins an exact cursor and epoch and ignores callbacks from a closed source", () => {
  const { join, sources, received, close } = fixture();
  try {
    const id = "9007199254740993";
    const leave = join("session", "repo");
    sources[0].emit("data", { id, repo: "repo", epoch: "a" });
    const aligned = join("session", "repo", id);
    expect(sources).toHaveLength(1);
    expect(join("session", "repo", "9007199254740992")).toBeDefined();
    expect(join("session", "repo", id, "b")).toBeDefined();
    expect(sources).toHaveLength(3);
    leave!();
    aligned!();
    expect(sources[0].cancelled).toBe(1);
    expect(join("session", "repo", id)).toBeDefined();
    sources[0].emit("error", new Error("late cancellation"));
    sources[0].emit("end");
    sources[0].emit("data", { id: "9007199254740994", repo: "repo", epoch: "a" });
    sources[3].emit("data", { id: "9007199254740994", repo: "other", epoch: "a" });
    expect(received).toEqual([id, "end"]);
    expect(sources[3].cancelled).toBe(1);
  } finally { close(); }
});

test("applies new limits to admissions and preserves current readers", () => {
  const { join, limits, sources, close } = fixture();
  try {
    const first = join("A", "repo");
    expect(join("B", "repo")).toBeDefined();
    limits.webSubscriptions = limits.webReaders = 1;
    expect(join("A", "repo")).toBeUndefined();
    expect(sources.every(source => source.cancelled === 0)).toBe(true);
    limits.webReaders = 4;
    expect(join("A", "repo")).toBeDefined();
    expect(join("C", "repo")).toBeUndefined();
    first!();
    limits.webSubscriptions = 3;
    expect(join("C", "repo")).toBeDefined();
    expect(sources).toHaveLength(3);
  } finally { close(); }
});

test("projects only bounded event settings and rejects malformed upstream limits", () => {
  const raw = defaultSystemSettings();
  expect(eventStreamLimits(raw)).toEqual({ webSubscriptions: 64, webReaders: 256, retrySeconds: 15 });
  for (const invalid of [{ webReaders: 0 }, { webSubscriptions: 2049 }, { retrySeconds: 1.5 }, { retrySeconds: "20" }]) {
    expect(() => eventStreamLimits({ ...raw, ...invalid })).toThrow();
  }
});
