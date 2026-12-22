/**
 * [INPUT]: 并发上限、总容量、稳定任务 ID、版本与执行函数。
 * [OUTPUT]: 有界 FIFO、版本去重、排队取消和同一任务的串行重试。
 * [POS]: 平台调度器的单类任务队列，由 p-queue 分配执行槽，业务端负责持久化和授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import PQueue from "p-queue";

export type TaskPoolResult = "started" | "queued" | "duplicate" | "full";
type Entry = {
  version: number; run: () => Promise<void>; priority: number; controller: AbortController;
};

export class BackgroundTaskPool {
  private readonly queue: PQueue;
  private readonly active = new Map<string, Entry>();
  private readonly waiting = new Map<string, Entry>();
  private sequence = 0;

  constructor(readonly concurrency: number, readonly total: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("Invalid task pool concurrency");
    if (!Number.isInteger(total) || total < concurrency) throw new Error("Invalid task pool capacity");
    this.queue = new PQueue({ concurrency });
  }

  get running() { return this.active.size; }
  get runningIds() { return [...this.active.keys()]; }
  get queued() { return this.waiting.size; }

  has(key: string, version: number) {
    const task = this.waiting.get(key) ?? this.active.get(key);
    return task !== undefined && task.version >= version;
  }

  enqueue(key: string, run: Entry["run"], version = 0): TaskPoolResult {
    if (!key || this.has(key, version)) return "duplicate";
    if (this.waiting.has(key)) this.cancel(key);
    else if (this.running + this.queued >= this.total) return "full";

    // 上一版本退出前不占用第二个执行槽，恢复时按原入队序号与其他等待项排序。
    const entry = { version, run, priority: -this.sequence++, controller: new AbortController() };
    this.waiting.set(key, entry);
    if (!this.active.has(key)) this.submit(key, entry);
    return this.waiting.has(key) ? "queued" : "started";
  }

  cancel(key: string) {
    const task = this.waiting.get(key);
    if (!task) return false;
    this.waiting.delete(key);
    task.controller.abort();
    return true;
  }

  private submit(key: string, entry: Entry) {
    void this.queue.add(async () => {
      this.waiting.delete(key);
      this.active.set(key, entry);
      try {
        await Promise.resolve().then(entry.run);
      } finally {
        this.active.delete(key);
        const retry = this.waiting.get(key);
        if (retry) this.submit(key, retry);
      }
    }, { id: key, priority: entry.priority, signal: entry.controller.signal }).catch(() => {
      if (!entry.controller.signal.aborted) console.error("Background task failed.");
    });
  }
}
