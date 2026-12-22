/**
 * [INPUT]: Rust 平台任务租约、Web 导入会话和导入进程状态。
 * [OUTPUT]: 由 Rust 持久队列领取的仓库导入执行与租约回写。
 * [POS]: Web 仅保留第三方导入业务适配，不再维护本地调度、容量或恢复循环。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { status } from "@grpc/grpc-js";
import { restoreTaskSession } from "@/lib/auth/session";
import { readOpenGitConfig } from "@/lib/opengit/config";
import { OpenGitGrpcError, openGitClient, type ReadonlyOpenGitClient } from "@/lib/opengit/grpc";
import { authorize, type Access } from "./access";
import { failQueued, jobById, taskBinding } from "./jobs";
import { execute } from "./runner";
import { account } from "./storage";
import { BackgroundTaskPool } from "./task-pool";
import { importLimits } from "./limits";
import { liveLeases, queuedJobs } from "./jobs";

type ClaimedTask = { id?: unknown; actor?: unknown; kind?: unknown; payload?: unknown; attempts?: unknown; leaseToken?: unknown };
const workerToken = () => process.env.OPENGIT_PLATFORM_TASK_TOKEN?.trim() || "";
const active = new Set<string>();
let schedule: { wake: () => void; stop: () => void } | undefined;

function claimId(task: ClaimedTask) {
  return typeof task.id === "string" && task.id ? task.id : "";
}
function claimToken(task: ClaimedTask) {
  return typeof task.leaseToken === "string" && task.leaseToken ? task.leaseToken : "";
}
function payloadId(task: ClaimedTask) {
  return payloadValue(task, "job_id");
}
function payloadVersion(task: ClaimedTask) {
  try {
    const value = JSON.parse(typeof task.payload === "string" ? task.payload : "{}");
    return Number(value?.version);
  } catch {
    return NaN;
  }
}
function payloadValue(task: ClaimedTask, key: string) {
  try {
    const value = JSON.parse(typeof task.payload === "string" ? task.payload : "{}");
    return value && typeof value[key] === "string" ? value[key] : "";
  } catch {
    return "";
  }
}
async function fail(client: ReadonlyOpenGitClient, id: string, token: string, error: string) {
  await client.failPlatformTask(workerToken(), { id, leaseToken: token, error }).catch(() => undefined);
}
async function complete(client: ReadonlyOpenGitClient, id: string, token: string) {
  await client.completePlatformTask(workerToken(), { id, leaseToken: token }).catch(() => undefined);
}

async function dispatch(client: ReadonlyOpenGitClient, task: ClaimedTask) {
  const platformId = claimId(task);
  const leaseToken = claimToken(task);
  const actor = typeof task.actor === "string" ? task.actor : "";
  const user = payloadValue(task, "account");
  const jobId = payloadId(task);
  const taskVersion = payloadVersion(task);
  console.error("IMPORT TRACE CLAIM", JSON.stringify({ platformId, actor, user, jobId, taskVersion, kind: task.kind }));
  if (!platformId || !leaseToken || !actor || !user || !jobId || !Number.isSafeInteger(taskVersion) || taskVersion < 1 || task.kind !== "repository.import") {
    if (platformId && leaseToken) await fail(client, platformId, leaseToken, "invalid repository import payload");
    return;
  }
  let job;
  try {
    job = jobById(user, jobId);
    if (job.version !== taskVersion || job.state !== "queued") {
      console.error("IMPORT TRACE STALE", JSON.stringify({ jobVersion: job.version, taskVersion, state: job.state }));
      await complete(client, platformId, leaseToken);
      return;
    }
    const session = job.taskSession && restoreTaskSession(job.taskSession, taskBinding(user, job.id, job.version));
    if (!session || session.login !== actor || account(session.login) !== user) {
      console.error("IMPORT TRACE SESSION", JSON.stringify({ hasSession: Boolean(session), actor, login: session?.login, user }));
      failQueued(user, job, "interrupted");
      await complete(client, platformId, leaseToken);
      return;
    }
    let access: Access;
    try {
      access = await authorize(session);
    } catch (error) {
      if (error instanceof OpenGitGrpcError && [status.UNAVAILABLE, status.DEADLINE_EXCEEDED, status.RESOURCE_EXHAUSTED].includes(error.code)) {
        await fail(client, platformId, leaseToken, "upstream unavailable");
        return;
      }
      failQueued(user, job, "interrupted");
      await fail(client, platformId, leaseToken, "interrupted");
      return;
    }
    const abort = new AbortController();
    let heartbeat = false;
    const timer = setInterval(() => {
      if (heartbeat) return;
      heartbeat = true;
      void (async () => {
        try {
          const cancelled = await client.isPlatformTaskCancelled(workerToken(), { id: platformId, leaseToken });
          if (cancelled.applied) {
            abort.abort();
            return;
          }
          const renewed = await client.renewPlatformTask(workerToken(), { id: platformId, leaseToken });
          if (!renewed.applied) abort.abort();
        } catch {
          abort.abort();
        } finally {
          heartbeat = false;
        }
      })();
    }, 15_000);
    try {
      const outcome = await execute(access, job, abort);
      console.error("IMPORT TRACE OUTCOME", JSON.stringify({ jobId, outcome, state: job.state, error: job.error }));
      if (outcome === "deferred") {
        await client.releasePlatformTask(workerToken(), { id: platformId, leaseToken }).catch(() => undefined);
        return;
      }
      const finalState = String(job.state);
      if (["done", "ready", "unknown", "conflict"].includes(finalState)) {
        await client.completePlatformTask(workerToken(), { id: platformId, leaseToken }).catch(() => undefined);
      } else if (finalState !== "cancelled") {
        await fail(client, platformId, leaseToken, job.error || "import failed");
      }
    } finally {
      clearInterval(timer);
    }
  } catch (error) {
    console.error("IMPORT TRACE ERROR", JSON.stringify({ jobId, error: error instanceof Error ? error.message : String(error) }));
    await fail(client, platformId, leaseToken, error instanceof Error ? error.message : "import failed");
  }
}

async function fill() {
  const token = workerToken();
  if (!token) return;
  const client = openGitClient();
  const task = await client.claimPlatformTask(token, { kind: "repository.import" }).catch(() => ({}));
  if (!claimId(task)) return;
  const id = claimId(task);
  if (active.has(id)) return;
  active.add(id);
  void dispatch(client, task).finally(() => {
    active.delete(id);
    schedule?.wake();
  });
}

export function startImports() {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote" || !process.env.WEB_IMPORT_SOCKET?.trim() ||
      !readOpenGitConfig() || !(process.env.WEB_IMPORT_DB?.trim() || process.env.WEB_SESSION_DB?.trim()) || !workerToken()) return;
  if (schedule) return schedule;
  let pending = false;
  let busy = false;
  const wake = () => {
    if (busy) { pending = true; return; }
    busy = true;
    void fill().catch(() => undefined).finally(() => {
      busy = false;
      if (pending) { pending = false; wake(); }
    });
  };
  const timer = setInterval(wake, 1000);
  timer.unref();
  schedule = { wake, stop: () => { clearInterval(timer); schedule = undefined; } };
  wake();
  return schedule;
}

export function wakeImports() {
  startImports()?.wake();
}

// Compatibility surface for old callers. Runtime dispatch never enqueues here.
// Rust owns durable claims, leases, retries and execution capacity.
export const importTaskPool = new BackgroundTaskPool(importLimits.concurrency, importLimits.total);

/** Compatibility query for legacy test callers. Durable execution is owned by Rust. */
export function availableJobs(workerIds: string[]) {
  const runningIds = importTaskPool.runningIds;
  const busy = new Set([...liveLeases(), ...runningIds, ...workerIds]);
  const slots = importLimits.concurrency - busy.size;
  if (slots <= 0) return [] as { user: string; id: string; version: number }[];
  return queuedJobs().filter(job => !busy.has(job.id)).slice(0, slots);
}
