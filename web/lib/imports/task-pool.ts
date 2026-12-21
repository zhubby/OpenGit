/**
 * [INPUT]: 带稳定任务键的后台异步工作。
 * [OUTPUT]: 有界 FIFO 执行、重复入队保护、排队取消和运行计数。
 * [POS]: Web BFF 的进程级执行层，持久状态仍由具体任务库保存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type TaskPoolResult = "started" | "queued" | "duplicate" | "full";
type Entry = { key: string; run: () => Promise<void> };

export class BackgroundTaskPool {
  private readonly activeLimit: number;
  private readonly totalLimit: number;
  private active = 0;
  private queue: Entry[] = [];
  private keys = new Set<string>();

  constructor(activeLimit: number, totalLimit: number) {
    if (!Number.isInteger(activeLimit) || activeLimit < 1) throw new Error("Invalid task pool concurrency");
    if (!Number.isInteger(totalLimit) || totalLimit < activeLimit) throw new Error("Invalid task pool capacity");
    this.activeLimit = activeLimit;
    this.totalLimit = totalLimit;
  }
  get running() { return this.active; }
  get queued() { return this.queue.length; }
  enqueue(key: string, run: () => Promise<void>): TaskPoolResult {
    if (!key || this.keys.has(key)) return "duplicate";
    if (this.active + this.queue.length >= this.totalLimit) return "full";
    this.keys.add(key);
    this.queue.push({ key, run });
    return this.pump() ? "started" : "queued";
  }
  cancel(key: string) {
    const index = this.queue.findIndex(entry => entry.key === key);
    if (index < 0) return false;
    this.queue.splice(index, 1);
    this.keys.delete(key);
    return true;
  }
  private pump() {
    let started = false;
    while (this.active < this.activeLimit && this.queue.length) {
      const entry = this.queue.shift()!;
      this.active += 1;
      started = true;
      void Promise.resolve().then(entry.run).catch(() => undefined).finally(() => {
        this.active -= 1;
        this.keys.delete(entry.key);
        this.pump();
      });
    }
    return started;
  }
}

const state = globalThis as typeof globalThis & { __opengitImportTaskPool?: BackgroundTaskPool };
export const importTaskPool = state.__opengitImportTaskPool ??= new BackgroundTaskPool(2, 18);
