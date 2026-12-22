/**
 * [INPUT]: 平台任务名称、资源上限、周期和执行函数。
 * [OUTPUT]: 按任务类型隔离的执行队列、启动即运行且不重叠的周期任务。
 * [POS]: Web Node 进程内唯一注册表，跨启动钩子、路由和服务端页面复用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { BackgroundTaskPool } from "./task-pool";

type Limits = { concurrency: number; total: number };
type Schedule = { wake: () => void; stop: () => void };

export class TaskScheduler {
  private readonly pools = new Map<string, BackgroundTaskPool>();
  private readonly schedules = new Map<string, Schedule>();

  pool(name: string, { concurrency, total }: Limits) {
    const existing = this.pools.get(name);
    if (existing) {
      if (existing.concurrency !== concurrency || existing.total !== total) throw new Error("Conflicting task limits");
      return existing;
    }
    const pool = new BackgroundTaskPool(concurrency, total);
    this.pools.set(name, pool);
    return pool;
  }

  every(name: string, intervalMs: number, run: () => void | Promise<void>): Schedule {
    const existing = this.schedules.get(name);
    if (existing) return existing;
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 2147483647) throw new Error("Invalid task interval");
    let running = false;
    let pending = false;
    const wake = () => {
      if (this.schedules.get(name) !== schedule) return;
      if (running) { pending = true; return; }
      running = true;
      void Promise.resolve().then(run).catch(() => {
        console.error("Periodic task failed", name);
      }).finally(() => {
        running = false;
        if (pending) { pending = false; wake(); }
      });
    };
    const timer = setInterval(wake, intervalMs);
    timer.unref();
    const schedule = { wake, stop: () => {
      clearInterval(timer);
      if (this.schedules.get(name) === schedule) this.schedules.delete(name);
    } };
    this.schedules.set(name, schedule);
    wake();
    return schedule;
  }
}

const runtime = globalThis as typeof globalThis & { __opengitTasks?: TaskScheduler };
export const platformTasks = runtime.__opengitTasks ??= new TaskScheduler();
