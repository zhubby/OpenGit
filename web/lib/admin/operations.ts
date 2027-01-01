/**
 * [INPUT]: 当前管理员令牌、搜索索引、监控和本人平台任务响应。
 * [OUTPUT]: 状态、最近巡检和回收摘要及任务列表，时间与计数使用十进制字符串。
 * [POS]: 运维页和刷新接口共用白名单投影，不向浏览器传递任务参数、租约和原始错误。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import type { RpcValue } from "@/lib/api/opengit";
import { projectCounter } from "@/lib/opengit/contracts";
import { openGitClient } from "@/lib/opengit/grpc";

export type Report = { completed: string; skipped: string; failed: string; finished: string };
export type OperationTask = { id: string; kind: string; state: string; attempts: string; updated: string };
export type OperationsSnapshot = {
  index: { indexes: { state: string }[]; truncated: boolean };
  monitoring: { running: boolean; lastVerify: Report | null; lastGc: Report | null };
  tasks: { tasks: OperationTask[] };
};

function rows(value: unknown, limit: number): RpcValue[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error("Invalid operations page.");
  return value;
}

function report(value: unknown): Report | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid maintenance report.");
  const row = value as RpcValue;
  return {
    completed: projectCounter(row.completed, "uint64"),
    skipped: projectCounter(row.skipped, "uint64"),
    failed: projectCounter(row.failed, "uint64"),
    finished: projectCounter(row.finished),
  };
}

export function projectOperationTask(row: RpcValue): OperationTask {
  const { id, kind, state } = row;
  if (typeof id !== "string" || !id || typeof kind !== "string" || typeof state !== "string") {
    throw new Error("Invalid platform task.");
  }
  return { id, kind, state, attempts: projectCounter(row.attempts), updated: projectCounter(row.updated) };
}

export async function loadAdminOperations(token: string, requestId?: string): Promise<OperationsSnapshot> {
  const client = openGitClient();
  const [index, monitoring, tasks] = await Promise.all([
    client.getSearchIndexStatus(token, { repo: "", after: "0", limit: "100" }, requestId),
    client.getMonitoring(token, requestId),
    client.listPlatformTasks(token, { after: "", limit: "50", kind: "" }, requestId),
  ]);
  return {
    index: {
      indexes: rows(index.indexes, 100).map(row => ({ state: String(row.state ?? "") })),
      truncated: index.truncated === true,
    },
    monitoring: {
      running: monitoring.running === true,
      lastVerify: report(monitoring.lastVerify),
      lastGc: report(monitoring.lastGc),
    },
    tasks: { tasks: rows(tasks.tasks, 50).map(projectOperationTask) },
  };
}
