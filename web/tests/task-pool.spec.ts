/**
 * [INPUT]: 有界后台任务和可控完成信号。
 * [OUTPUT]: 并发与容量、全局 FIFO、队列隔离、周期唤醒、跨版本重试和排队取消回归。
 * [POS]: 进程级任务池的纯单元测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { TaskScheduler } from "../lib/tasks/scheduler";
import { BackgroundTaskPool } from "../lib/tasks/task-pool";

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
  expect(pool.enqueue("f", () => work("full"))).toBe("full");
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
  expect(pool.cancel("first")).toBe(false);
  expect(pool.cancel("second")).toBe(true);
  expect(pool.cancel("second")).toBe(false);
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(pool.queued).toBe(0);
});

test("starts tasks in global FIFO order regardless of who submitted them", async () => {
  const pool = new BackgroundTaskPool(2, 9);
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  for (const id of ["a1", "a2", "a3", "a4", "b1", "b2", "c1", "c2"]) {
    pool.enqueue(id, async () => { order.push(id); await gate; });
  }
  await expect.poll(() => order).toEqual(["a1", "a2"]);
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(order).toEqual(["a1", "a2", "a3", "a4", "b1", "b2", "c1", "c2"]);
});

test("cancelling a task immediately frees capacity and re-enqueue places it last", async () => {
  const pool = new BackgroundTaskPool(1, 4);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const work = (id: string) => async () => { order.push(id); };
  pool.enqueue("a1", () => gate);
  pool.enqueue("a2", work("a2"));
  pool.enqueue("b1", work("cancelled"));
  pool.enqueue("c1", work("c1"));
  expect(pool.cancel("b1")).toBe(true);
  expect(pool.enqueue("b1", work("b1"))).toBe("queued");
  expect(pool.queued).toBe(3);
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(order).toEqual(["a2", "c1", "b1"]);
});

test("serializes a newer revision behind its running predecessor without blocking other work", async () => {
  const pool = new BackgroundTaskPool(2, 4);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  pool.enqueue("job", async () => { await gate; order.push("finished"); }, 1);
  const retry = async () => { order.push("retry"); };
  expect(pool.enqueue("job", retry, 3)).toBe("queued");
  expect(pool.enqueue("job", retry, 3)).toBe("duplicate");
  expect(pool.enqueue("job", retry, 1)).toBe("duplicate");
  expect(pool.enqueue("other", async () => { order.push("other"); })).toBe("started");
  await expect.poll(() => order).toEqual(["other"]);
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(order).toEqual(["other", "finished", "retry"]);
});

test("cancels a deferred retry and skips superseded waiting revisions", async () => {
  const pool = new BackgroundTaskPool(1, 3);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const work = (id: string) => async () => { order.push(id); };
  pool.enqueue("running", () => gate, 1);
  expect(pool.enqueue("running", work("cancelled"), 3)).toBe("queued");
  expect(pool.cancel("running")).toBe(true);
  pool.enqueue("waiting", work("old"), 1);
  expect(pool.enqueue("waiting", work("new"), 3)).toBe("queued");
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(order).toEqual(["new"]);
});

test("counts a deferred retry against total capacity and keeps its position in the queue", async () => {
  const pool = new BackgroundTaskPool(1, 3);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const work = (id: string) => async () => { order.push(id); };
  pool.enqueue("first", () => gate, 1);
  expect(pool.enqueue("first", work("retry"), 3)).toBe("queued");
  expect(pool.enqueue("later", work("later"), 1)).toBe("queued");
  expect(pool.enqueue("extra", work("overflow"), 1)).toBe("full");
  expect(pool.queued).toBe(2);
  release();
  await expect.poll(() => pool.running).toBe(0);
  expect(order).toEqual(["retry", "later"]);
});

test("a blocked retry can be cancelled without holding an unrelated slot", async () => {
  const pool = new BackgroundTaskPool(2, 3);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  pool.enqueue("first", () => gate, 1);
  pool.enqueue("first", async () => { order.push("retry"); }, 3);
  expect(pool.enqueue("later", async () => { order.push("later"); }, 1)).toBe("started");
  expect(pool.running).toBe(2);
  expect(pool.cancel("first")).toBe(true);
  await expect.poll(() => order).toEqual(["later"]);
  release();
  await expect.poll(() => pool.running).toBe(0);
});

test("registered workloads isolate ids and capacity across types", async () => {
  const scheduler = new TaskScheduler();
  const limits = { concurrency: 1, total: 1 };
  const first = scheduler.pool("a", limits);
  expect(scheduler.pool("a", limits)).toBe(first);
  expect(() => scheduler.pool("a", { ...limits, total: 2 })).toThrow("Conflicting");
  const second = scheduler.pool("b", limits);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  expect(first.enqueue("same-id", () => gate)).toBe("started");
  expect(first.enqueue("extra", () => gate)).toBe("full");
  expect(second.enqueue("same-id", async () => {})).toBe("started");
  await expect.poll(() => second.running).toBe(0);
  expect(first.running).toBe(1);
  release();
  await expect.poll(() => first.running).toBe(0);
});

test("runs once at startup, coalesces concurrent wakes and stops cleanly", async () => {
  const scheduler = new TaskScheduler();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let runs = 0;
  const task = scheduler.every("janitor", 60_000, async () => {
    runs++;
    await gate;
  });
  try {
    await expect.poll(() => runs).toBe(1);
    expect(scheduler.every("janitor", 60_000, () => { runs++; })).toBe(task);
    task.wake();
    task.wake();
    await Promise.resolve();
    expect(runs).toBe(1);
    release();
    await expect.poll(() => runs).toBe(2);
  } finally { task.stop(); }
  task.wake();
  await Promise.resolve();
  expect(runs).toBe(2);
});
