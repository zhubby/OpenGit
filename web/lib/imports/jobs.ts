/**
 * [INPUT]: 原会话、本人命名空间、来源平台与实例、存储层请求摘要、目标版本和预检快照。
 * [OUTPUT]: 任务幂等登记、稳定的平台任务 ID、全平台排队、预检名额预留、执行租约、取消、过期回收和按活跃状态筛选的脱敏结果。
 * [POS]: SQLite 按版本写入并同步记录终态通知。仅排队任务自动恢复，执行中断须核验目标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { sealTaskSession, type Session } from "@/lib/auth/session";
import { activeImportSql, atomic, database, importRequestDigest, randomId } from "./storage";
import { canRetry, isFinished, type Stage } from "./stages";
import type { Instance } from "./source";
import { importLimits } from "./limits";

export type { Stage } from "./stages";
export type Snapshot = {
  branch: string; digest: string; objects: number; bytes: string; submodules: number;
  branches: number; tags: number; notes: number; lfs: { oid: string; size: string }[];
};
export type Source = Instance & { owner: string; name: string; branch: string; credentialId: string; source: string; history: boolean };
export type Job = Source & {
  id: string; version: number; state: Stage; updated: number; orgRole: string;
  platformId?: string; taskSession?: string; waitingFor?: Stage; snapshot?: Snapshot; checkedAt?: number; repoId?: string; repoVersion?: string;
  error?: string; grantId?: string; creatorHash?: string; gitVerified?: boolean;
  cursor?: string; projectId?: number; historyStarted?: number; historyEnded?: number; pages?: number;
  imported: number; skipped: number; excluded: number; mappings: number; attempts: number;
};
export type JobAction = "confirm" | "retry" | "cancel";
export const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function platformTaskId(id: string, version: number) {
  return digestOf(["repository.import", id, version]).slice(0, 32);
}
export function taskBinding(user: string, id: string, version: number) {
  return JSON.stringify(["repository.import", user, id, version]);
}
export const leaseMs = 45_000;
export const snapshotMs = 30 * 60_000;
const day = 86400_000;

export class JobError extends Error {
  constructor(readonly reason: string, readonly status = 409) { super(reason); }
}

function readJob(state: unknown): Job {
  const job = JSON.parse(String(state)) as Job;
  // 启动归一化已经为持久任务补齐 provider。这里仅保留旧任务的稳定平台 ID 回填。
  if (!job.provider) throw new JobError("invalid task state", 500);
  if (job.state === "queued") job.platformId ??= platformTaskId(job.id, job.version);
  return job;
}

export function report(job: Job) {
  const { id, source, owner, name, version, history, state, updated, checkedAt, repoId, error, snapshot, orgRole, gitVerified, imported, skipped, excluded, mappings, attempts, pages, projectId, historyStarted, historyEnded } = job;
  const { branch, digest, branches, tags, notes, submodules, objects, bytes } = snapshot ?? {} as Snapshot;
  return { id, source, owner, name, version, history, state, updated, checkedAt, repoId, error, orgRole, gitVerified, imported, skipped, excluded, mappings, attempts, pages, projectId, historyStarted, historyEnded,
    snapshot: snapshot && { branch, digest, branches, tags, notes, submodules, objects, bytes, lfsCount: snapshot.lfs.length,
      lfsBytes: snapshot.lfs.reduce((a, b) => a + BigInt(b.size), BigInt(0)).toString() } };
}
export type Report = ReturnType<typeof report>;
export function jobById(user: string, id: string) {
  const row = database().prepare("SELECT state FROM imports WHERE account=? AND id=?").get(user, id);
  if (!row) throw new JobError("missing", 404);
  return readJob(row.state);
}
export function reports(user: string, activeOnly = false) {
  const filter = activeOnly ? `AND ${activeImportSql}` : "";
  return database().prepare(`SELECT state FROM imports WHERE account=? ${filter} ORDER BY updated DESC LIMIT 50`)
    .all(user).map(row => report(readJob(row.state)));
}

// 顶栏轮询只读进度，避免反复解析整个 LFS 快照并计算汇总大小。
export function activeImports(user: string) {
  return database().prepare(`SELECT id,json_extract(state,'$.owner') AS owner,json_extract(state,'$.name') AS name,
    json_extract(state,'$.state') AS state FROM imports WHERE account=? AND ${activeImportSql} ORDER BY updated DESC LIMIT 50`)
    .all(user);
}

export function save(user: string, job: Job, change: Partial<Job>, leased: boolean) {
  const now = Date.now();
  const next = { ...job, ...change, updated: now, version: job.version + 1 };
  if (next.state !== "queued") next.taskSession = undefined;
  const result = database().prepare("UPDATE imports SET state=?,revision=?,updated=?,lease=? WHERE account=? AND id=? AND revision=?")
    .run(JSON.stringify(next), next.version, now, leased ? now + leaseMs : 0, user, job.id, job.version);
  if (result.changes !== 1) throw new JobError("stale");
  Object.assign(job, next);
}
function interruptionState(job: Job) {
  return (job.creatorHash || job.repoId) && !job.gitVerified ? "unknown" : "failed";
}

export function failQueued(user: string, job: Job, error: string) {
  if (job.state !== "queued") return false;
  try {
    save(user, job, { state: interruptionState(job), error, waitingFor: undefined }, false);
    return true;
  } catch (cause) {
    if (cause instanceof JobError && cause.reason === "stale") return false;
    throw cause;
  }
}
export function renew(user: string, job: Job) {
  const result = database().prepare("UPDATE imports SET lease=? WHERE account=? AND id=? AND revision=? AND lease>?")
    .run(Date.now() + leaseMs, user, job.id, job.version, Date.now());
  return result.changes === 1;
}
export function recover() {
  const now = Date.now();
  atomic(db => {
    db.prepare("DELETE FROM imports WHERE lease=0 AND updated<? AND json_extract(state,'$.state') <> 'queued'").run(now - 7 * day);
    const rows = db.prepare(`SELECT account,state,lease FROM imports WHERE lease>0 AND lease<=?
      UNION ALL SELECT account,state,lease FROM imports WHERE lease=0 AND json_extract(state,'$.state')='ready'
        AND coalesce(json_extract(state,'$.checkedAt'),0)<?`)
      .all(now, now - snapshotMs);
    for (const row of rows) {
      const job = readJob(row.state);
      save(String(row.account), job, { state: interruptionState(job), error: row.lease ? "interrupted" : "expired" }, false);
    }
  });
}

export function liveLeases() {
  return database().prepare("SELECT id FROM imports WHERE lease>?").all(Date.now()).map(row => String(row.id));
}

function capacity(preview: boolean) {
  const queued = database().prepare("SELECT COUNT(*) AS n FROM imports WHERE json_extract(state,'$.state')='queued'").get();
  if (Number(queued?.n) + liveLeases().length >= importLimits.total) throw new JobError("busy", 429);
  if (!preview) return;
  // 预检在排队时即占用待确认名额。已有建仓意图的核验重试不会再生成待确认快照。
  const count = database().prepare(`SELECT COUNT(*) AS n FROM imports WHERE
    (json_extract(state,'$.state')='ready' AND json_extract(state,'$.checkedAt')>=?) OR (json_extract(state,'$.creatorHash') IS NULL AND (
      (json_extract(state,'$.state')='queued' AND json_extract(state,'$.waitingFor')='checking') OR
      (json_extract(state,'$.state')='checking' AND lease>?)))`).get(Date.now() - snapshotMs, Date.now());
  if (Number(count?.n) >= importLimits.previews) throw new JobError("busy", 429);
}

// 调度扫描只取索引和身份，不重复加载排队任务的完整 LFS 清单。
export function queuedJobs() {
  return database().prepare(`SELECT account AS user,id,revision AS version FROM imports
    WHERE json_extract(state,'$.state')='queued' ORDER BY updated,rowid LIMIT ?`)
    .all(importLimits.total) as {user: string; id: string; version: number}[];
}

export function admit(user: string, job: Job) {
  return atomic(db => {
    const row = db.prepare("SELECT revision,state FROM imports WHERE account=? AND id=?").get(user, job.id) as { revision?: number; state?: string } | undefined;
    if (!row || row.revision !== job.version) return false;
    const current = readJob(row.state);
    if (!current.waitingFor || current.state !== "queued") return false;
    if (liveLeases().length >= importLimits.concurrency) return false;
    save(user, job, { state: current.waitingFor, waitingFor: undefined }, true);
    return true;
  });
}
export function createJob(user: string, input: Source, orgRole: string, key: string, session?: Session) {
  const digest = importRequestDigest(input);
  return atomic(db => {
    const previous = db.prepare("SELECT digest,state FROM imports WHERE account=? AND request_key=?").get(user, key);
    if (previous) {
      if (previous.digest !== digest) throw new JobError("stale");
      return { job: readJob(previous.state), start: false };
    }
    capacity(true);
    const job: Job = { ...input, id: randomId(), version: 1, state: "queued", waitingFor: "checking", updated: Date.now(), orgRole, imported: 0, skipped: 0, excluded: 0, mappings: 0, attempts: 0 };
    job.platformId = platformTaskId(job.id, job.version);
    if (session) job.taskSession = sealTaskSession(session, taskBinding(user, job.id, job.version));
    db.prepare("INSERT INTO imports VALUES(?,?,?,?,?,?,?,?)").run(job.id, user, key, digest, job.version, 0, job.updated, JSON.stringify(job));
    return { job, start: true };
  });
}
export function actionJob(user: string, id: string, operation: JobAction, version: number, digest: string, key: string, session?: Session) {
  const fingerprint = digestOf([id, operation, version, digest]);
  return atomic(db => {
    const job = jobById(user, id);
    const previous = db.prepare("SELECT digest FROM import_actions WHERE account=? AND request_key=?").get(user, key);
    if (previous) {
      if (previous.digest !== fingerprint) throw new JobError("stale");
      // 平台取消可以幂等重放，但仅限本次取消写入的版本。后续重试已拥有新的平台 ID。
      const cancelId = operation === "cancel" && job.version === version + 1 ? job.platformId : undefined;
      return { job, start: false, cancelId };
    }
    if (job.version !== version) throw new JobError("stale");
    if (operation === "confirm" && (job.state !== "ready" || !job.snapshot || job.snapshot.digest !== digest ||
      !job.checkedAt || Date.now() - job.checkedAt > snapshotMs)) throw new JobError("stale");
    if (operation === "retry" && !canRetry(job.state)) throw new JobError("stale");
    if (operation === "cancel" && isFinished(job.state)) throw new JobError("stale");
    const running = operation !== "cancel";
    const state: Stage = operation === "confirm" ? "downloading" : operation === "retry" ?
      job.gitVerified ? "history" : job.repoId ? "verifying" : "checking"
      : (job.creatorHash || job.repoId) && !job.gitVerified ? "unknown" : "cancelled";
    if (running) capacity(state === "checking" && !job.creatorHash);
    const taskSession = running && session ? sealTaskSession(session, taskBinding(user, id, job.version + 1)) : undefined;
    const platformId = running ? platformTaskId(id, job.version + 1) : job.platformId;
    save(user, job, { platformId, taskSession, state: running ? "queued" : state, waitingFor: running ? state : undefined, error: state === "unknown" ? "interrupted" : undefined, attempts: job.attempts + Number(running) }, false);
    db.prepare("INSERT INTO import_actions VALUES(?,?,?,?)").run(user, key, id, fingerprint);
    return { job, start: true, cancelId: operation === "cancel" ? platformId : undefined };
  });
}
