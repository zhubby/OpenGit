/**
 * [INPUT]: 带稳定任务键的后台异步工作。
 * [OUTPUT]: 有界 FIFO 执行、重复入队保护、排队取消和运行计数。
 * [POS]: Web BFF 的进程级执行层，持久状态仍由具体任务库保存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type TaskPoolResult = "started" | "queued" | "duplicate" | "full";
type Entry = { key: string; version: number; run: () => Promise<void> };

export class BackgroundTaskPool {
  private readonly activeLimit: number;
  private readonly totalLimit: number;
  private active = 0;
  private queue: Entry[] = [];
  private runningEntries = new Map<string, number>();

  constructor(activeLimit: number, totalLimit: number) {
    if (!Number.isInteger(activeLimit) || activeLimit < 1) throw new Error("Invalid task pool concurrency");
    if (!Number.isInteger(totalLimit) || totalLimit < activeLimit) throw new Error("Invalid task pool capacity");
    this.activeLimit = activeLimit;
    this.totalLimit = totalLimit;
  }
  get running() { return this.active; }
  get queued() { return this.queue.length; }
  enqueue(key: string, run: () => Promise<void>, version = 0): TaskPoolResult {
    if (!key) return "duplicate";
    const runningVersion = this.runningEntries.get(key);
    const queued = this.queue.filter(entry => entry.key === key);
    if (queued.some(entry => entry.version >= version) || runningVersion !== undefined && runningVersion >= version) return "duplicate";
    if (queued.length) this.queue = this.queue.filter(entry => entry.key !== key);
    if (this.active + this.queue.length >= this.totalLimit) return "full";
    this.queue.push({ key, version, run });
    // A newer revision waits for its predecessor even when another worker slot
    // is free. This prevents an old execution and its retry from overlapping.
    if (runningVersion !== undefined) return "queued";
    return this.pump() ? "started" : "queued";
  }
  get runningIds() { return [...this.runningEntries.keys()]; }
  has(key: string, version?: number) {
    const running = this.runningEntries.get(key);
    const queued = this.queue.find(entry => entry.key === key);
    return version === undefined
      ? running !== undefined || queued !== undefined
      : running === version || queued?.version === version;
  }
  cancel(key: string) {
    const index = this.queue.findIndex(entry => entry.key === key);
    if (index < 0) return false;
    this.queue.splice(index, 1);
    return true;
  }
  private pump() {
    let started = false;
    while (this.active < this.activeLimit && this.queue.length) {
      const first = this.queue[0];
      if (this.runningEntries.has(first.key)) {
        const index = this.queue.findIndex(entry => !this.runningEntries.has(entry.key));
        if (index < 0) break;
        this.queue.push(this.queue.splice(index, 1)[0]);
      }
      const entry = this.queue.shift()!;
      this.active += 1;
      this.runningEntries.set(entry.key, entry.version);
      started = true;
      void Promise.resolve().then(entry.run).catch(() => undefined).finally(() => {
        this.active -= 1;
        if (this.runningEntries.get(entry.key) === entry.version) this.runningEntries.delete(entry.key);
        this.pump();
      });
    }
    return started;
  }
}

const state = globalThis as typeof globalThis & { __opengitImportTaskPool?: BackgroundTaskPool };
export const importTaskPool = state.__opengitImportTaskPool ??= new BackgroundTaskPool(2, 18);
