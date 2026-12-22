/**
 * [INPUT]: Web 仓库导入与独立导入进程的容量约定。
 * [OUTPUT]: 进程调度与 SQLite 准入共用的全平台导入并发、任务和预检上限。
 * [POS]: 执行并发与 opengit-import 的两个执行槽保持一致。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const importLimits = { concurrency: 2, total: 18, previews: 18 } as const;
