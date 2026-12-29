/**
 * [INPUT]: Rust 平台任务租约、Web 导入会话和导入进程状态。
 * [OUTPUT]: 按入队 ID 执行导入、回写租约与结果、核对排队终态并回收过期快照。
 * [POS]: Rust 负责平台重试和领取，Web 只恢复本地业务状态，失去租约后不重放发布。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { status } from "@grpc/grpc-js";
import { restoreTaskSession } from "@/lib/auth/session";
import { readOpenGitConfig } from "@/lib/opengit/config";
import { OpenGitGrpcError, openGitClient, type ReadonlyOpenGitClient } from "@/lib/opengit/grpc";
import { authorize, type Access } from "./access";
import { failQueued, jobById, taskBinding, liveLeases, queuedJobs, recover, platformTaskId, type Job } from "./jobs";
import { execute } from "./runner";
import { account } from "./storage";
import { BackgroundTaskPool } from "./task-pool";
import { importLimits } from "./limits";

type ClaimedTask = { id?: unknown; actor?: unknown; kind?: unknown; payload?: unknown; attempts?: unknown; leaseToken?: unknown };
const workerToken = () => process.env.OPENGIT_PLATFORM_TASK_TOKEN?.trim() || "";
const active = new Set<string>();
let schedule: { wake: () => void; stop: () => void } | undefined;

function temporaryFailure(error: unknown) {
  return error instanceof OpenGitGrpcError &&
    [status.UNAVAILABLE, status.DEADLINE_EXCEEDED, status.RESOURCE_EXHAUSTED].includes(error.code);
}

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

// 只读原提交会话，按平台的实际终态收敛，不在 Web 复制最大重试次数。
async function reconcile(client: ReadonlyOpenGitClient, user: string, job: Job) {
  if (job.state !== "queued" || !job.platformId) return;
  const session = job.taskSession && restoreTaskSession(job.taskSession, taskBinding(user, job.id, job.version));
  if (!session || account(session.login) !== user) {
    failQueued(user, job, "interrupted");
    return;
  }
  try {
    const task = await client.getPlatformTask(session.token, { id: job.platformId });
    if (task.state === "failed") failQueued(user, job, "unavailable");
    else if (task.state === "cancelled" || task.state === "succeeded") failQueued(user, job, "interrupted");
  } catch (error) {
    // 避免在 Web 落库与 Rust 提交之间误判新任务。临时故障由下轮复核。
    if (error instanceof OpenGitGrpcError &&
        (error.code === status.UNAUTHENTICATED || (error.code === status.NOT_FOUND && Date.now() - job.updated > 60_000))) {
      failQueued(user, job, "interrupted");
    }
  }
}

export async function recoverImports(client: ReadonlyOpenGitClient = openGitClient()) {
  recover();
  await Promise.all(queuedJobs().map(({ user, id }) => reconcile(client, user, jobById(user, id))));
}

async function settle(client: ReadonlyOpenGitClient, id: string, leaseToken: string, job: Job) {
  if (job.platformId !== id) return fail(client, id, leaseToken, "superseded import");
  if (job.state === "ready" || job.state === "done") return complete(client, id, leaseToken);
  if (["failed", "unknown", "conflict", "cancelled"].includes(job.state)) {
    return fail(client, id, leaseToken, job.error || job.state);
  }
  // 未取得本地执行槽或旧执行者尚未失租，不消耗平台尝试次数。
  await client.releasePlatformTask(workerToken(), { id, leaseToken });
}

export async function dispatch(client: ReadonlyOpenGitClient, task: ClaimedTask, authorizeTask = authorize) {
  const platformId = claimId(task);
  const leaseToken = claimToken(task);
  const actor = typeof task.actor === "string" ? task.actor : "";
  const user = payloadValue(task, "account");
  const jobId = payloadId(task);
  const taskVersion = payloadVersion(task);
  if (!platformId || !leaseToken || !actor || !user || !jobId || !Number.isSafeInteger(taskVersion) || taskVersion < 1 || task.kind !== "repository.import") {
    if (platformId && leaseToken) await fail(client, platformId, leaseToken, "invalid repository import payload");
    return;
  }
  if (account(actor) !== user || platformTaskId(jobId, taskVersion) !== platformId) {
    await fail(client, platformId, leaseToken, "invalid task identity");
    return;
  }
  try {
    const job = jobById(user, jobId);
    if (job.platformId !== platformId || job.version !== taskVersion || job.state !== "queued") {
      await settle(client, platformId, leaseToken, job);
      return;
    }
    const session = job.taskSession && restoreTaskSession(job.taskSession, taskBinding(user, job.id, job.version));
    if (!session || session.login !== actor || account(session.login) !== user) {
      failQueued(user, job, "interrupted");
      await fail(client, platformId, leaseToken, "interrupted");
      return;
    }
    let access: Access;
    try {
      access = await authorizeTask(session);
    } catch (error) {
      if (temporaryFailure(error)) {
        await fail(client, platformId, leaseToken, "upstream unavailable");
        await reconcile(client, user, job);
        return;
      }
      failQueued(user, job, "interrupted");
      await fail(client, platformId, leaseToken, "interrupted");
      return;
    }
    const abort = new AbortController();
    let heartbeat = false;
    // Rust 租约 60 秒，单次请求最多 5 秒。一次暂时超时后允许下一轮续租。
    let renewedAt = Date.now();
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
          else renewedAt = Date.now();
        } catch (error) {
          if (!temporaryFailure(error) || Date.now() - renewedAt >= 30_000) abort.abort();
        } finally {
          heartbeat = false;
        }
      })();
    }, 15_000);
    try {
      await execute(access, job, abort);
      // 取消或恢复可能已经推进了数据库版本，不能用执行前的内存对象决定回执。
      await settle(client, platformId, leaseToken, jobById(user, jobId));
    } finally {
      clearInterval(timer);
    }
  } catch {
    await fail(client, platformId, leaseToken, "import failed");
  }
}

async function fill() {
  const token = workerToken();
  if (!token || liveLeases().length >= importLimits.concurrency) return;
  const client = openGitClient();
  const task = await client.claimPlatformTask(token, { kind: "repository.import" }).catch(() => ({}));
  if (!claimId(task)) return;
  const id = claimId(task);
  if (active.has(id)) {
    await client.releasePlatformTask(token, { id, leaseToken: claimToken(task) });
    return;
  }
  active.add(id);
  void dispatch(client, task).finally(() => {
    active.delete(id);
    // 让周期扫描再次领取，避免本地未准入后不断立即领取同一任务。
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
  let recovering = false;
  const sweep = () => {
    if (recovering) return;
    recovering = true;
    void recoverImports().catch(() => {
      console.warn("Import recovery failed, retrying on the next sweep.");
    }).finally(() => { recovering = false; });
  };
  const cleanup = setInterval(sweep, 15_000);
  cleanup.unref();
  const timer = setInterval(wake, 1000);
  timer.unref();
  schedule = { wake, stop: () => { clearInterval(timer); clearInterval(cleanup); schedule = undefined; } };
  sweep();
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
