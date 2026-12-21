/**
 * [INPUT]: 有界后台任务和可控完成信号。
 * [OUTPUT]: 并发上限、FIFO、重复入队和排队取消回归。
 * [POS]: 进程级任务池的纯单元测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { BackgroundTaskPool } from "../lib/imports/task-pool";

test("runs FIFO work within the concurrency limit and releases slots after failure", async () => {
  const pool = new BackgroundTaskPool(2, 5);
  const order: string[] = [];
  let active = 0;
  let maximum = 0;
  const gates = new Map<string, () => void>();
  const work = (key: string) => new Promise<void>(resolve => {
    order.push(key);
    active += 1;
    maximum = Math.max(maximum, active);
    gates.set(key, () => { active -= 1; resolve(); });
  });
  expect(pool.enqueue("a", () => work("a"))).toBe("started");
  expect(pool.enqueue("b", () => work("b"))).toBe("started");
  expect(pool.enqueue("c", () => work("c"))).toBe("queued");
  expect(pool.enqueue("d", () => Promise.reject(new Error("expected")))).toBe("queued");
  expect(pool.enqueue("e", () => work("e"))).toBe("queued");
  expect(pool.enqueue("e", () => work("duplicate"))).toBe("duplicate");
  await expect.poll(() => order).toEqual(["a", "b"]);
  gates.get("a")!();
  await expect.poll(() => order).toEqual(["a", "b", "c"]);
  gates.get("b")!();
  await expect.poll(() => order).toEqual(["a", "b", "c", "e"]);
  gates.get("c")!();
  gates.get("e")!();
  await expect.poll(() => pool.running).toBe(0);
  expect(maximum).toBe(2);
  expect(pool.queued).toBe(0);
});

test("cancels queued work without affecting a running task", async () => {
  const pool = new BackgroundTaskPool(1, 2);
  let release!: () => void;
  const running = new Promise<void>(resolve => { release = resolve; });
  expect(pool.enqueue("first", async () => running)).toBe("started");
  expect(pool.enqueue("second", async () => undefined)).toBe("queued");
  expect(pool.cancel("second")).toBe(true);
  expect(pool.cancel("second")).toBe(false);
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(pool.queued).toBe(0);
});
