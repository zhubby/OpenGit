/**
 * [INPUT]: 仓库导入业务阶段。
 * [OUTPUT]: 导入页、调度器、通知与持久化共用的终态和重试条件。
 * [POS]: 纯业务状态，不依赖浏览器或数据库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const terminalStates = ["done", "failed", "unknown", "conflict", "cancelled"] as const;
export type ImportOutcome = typeof terminalStates[number];
export type Stage = "queued" | "checking" | "ready" | "downloading" | "creating" | "publishing" | "verifying" | "history" | ImportOutcome;

export function isFinished(stage: Stage): stage is ImportOutcome {
  return terminalStates.some(value => value === stage);
}

export function canRetry(stage: Stage) {
  return stage === "failed" || stage === "unknown";
}
