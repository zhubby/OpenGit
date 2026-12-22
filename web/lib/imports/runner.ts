/**
 * [INPUT]: 已取得执行租约的任务、来源平台与实例、当前用户会话和受保护导入套接字。
 * [OUTPUT]: 确认前的冻结快照、私有仓库 ID、核验结果和可续传历史进度。
 * [POS]: 后台任务调度，写入结果不确定时按原 ID 核对，禁止接管同名仓库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { status } from "@grpc/grpc-js";
import { setTimeout as delay } from "node:timers/promises";
import { activeSession } from "@/lib/auth/session";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import { branchName } from "@/lib/api/validation";
import { type Access } from "./access";
import { migrate } from "./history-write";
import { admit, digestOf, failQueued, jobById, JobError, renew, save, snapshotMs, type Job, type Snapshot } from "./jobs";
import { policy, target } from "./policy";
import { sourceToken, isId } from "./storage";
import { worker } from "./worker";
import { instances } from "./instances";
import { parseSource, sameInstance } from "./source";
import { importTaskPool } from "./task-pool";

async function revoke({ client, session }: Access, id?: string) {
  if (id) await client.revokeRepositoryImport(session.token, { id }).catch(() => undefined);
}
export async function stop(access: Access, job: Job) {
  importTaskPool.cancel(job.id);
  await Promise.all([revoke(access, job.grantId), worker("cancel", { id: job.id }).catch(() => undefined)]);
  if (job.state === "cancelled") await worker("cleanup", { id: job.id }).catch(() => undefined);
}
async function preview(access: Access, job: Job) {
  let token: string;
  try { token = sourceToken(access.user, job.credentialId, job); }
  catch { throw new JobError("credential"); }
  const data = await worker<Snapshot>("preview", { id: job.id, source: job.source, provider: job.provider, instance: job.instance, branch: job.branch, token });
  if (!branchName(data.branch) || !/^[a-f0-9]{64}$/.test(data.digest) || !Array.isArray(data.lfs)) throw new JobError("refs");
  return data;
}

async function transfer(access: Access, job: Job, verify: boolean, check: () => void) {
  const { client, session, user } = access;
  const { repoId: repo, repoVersion: version, snapshot, id } = job;
  if (!snapshot || !repo || !version) throw new JobError("target");
  await target(access, job);
  if (!verify && await policy(access, job.owner) !== job.orgRole) throw new JobError("target");
  check();
  const ttl = Math.min(900, Math.floor((session.expiresAt - Date.now()) / 1000));
  if (ttl <= 0) throw new JobError("forbidden");
  const grant = await client.authorizeRepositoryImport(session.token, {
    repo, version, branch: snapshot.branch, task: id, refsDigest: snapshot.digest, orgRole: job.orgRole, ttl: String(ttl),
    verifyOnly: verify, lfs: snapshot.lfs,
  });
  if (typeof grant.token !== "string" || !grant.token || typeof grant.id !== "string" || !grant.id) throw new JobError("unavailable");
  try {
    check();
    save(user, job, { grantId: grant.id, state: verify ? "verifying" : "publishing" }, true);
    const result = await worker<{state: string}>(verify ? "verify" : "publish", {
      id, source: job.source, branch: snapshot.branch, digest: snapshot.digest, repo, version, name: job.name,
      owner: job.owner, login: session.login, grant: grant.token,
    });
    if (result.state === "conflict") throw new JobError("target");
    if (result.state !== "empty" && result.state !== "match") throw new JobError("unavailable");
    return result.state;
  } finally { await revoke(access, grant.id); }
}

async function publish(access: Access, job: Job, check: () => void) {
  const { client, session, user } = access;
  const snapshot = job.snapshot;
  if (!snapshot) throw new JobError("expired");
  let matched = false;
  if (!job.repoId) {
    if (await policy(access, job.owner) !== job.orgRole) throw new JobError("target");
    check();
    const creatorHash = digestOf(session.token);
    if (job.creatorHash && job.creatorHash !== creatorHash) throw new JobError("identity");
    save(user, job, { state: "creating", creatorHash }, true);
    const result = await client.createRepository(session.token, {
      owner: job.owner, name: job.name, branch: snapshot.branch, internal: false, readme: false,
    }, undefined, "import-" + job.id);
    if (!isId(result.id) || typeof result.version !== "string") throw new JobError("unavailable");
    check();
    save(user, job, { repoId: result.id, repoVersion: result.version, state: "verifying" }, true);
  }
  check();
  try { matched = await transfer(access, job, true, check) === "match"; }
  catch (cause) {
    if (!(cause instanceof JobError && cause.reason === "expired")) throw cause;
    check();
    const current = await preview(access, job);
    if (current.digest !== snapshot.digest || current.branch !== snapshot.branch) throw new JobError("changed");
    check();
    matched = await transfer(access, job, true, check) === "match";
  }
  if (!matched) {
    check();
    await transfer(access, job, false, check);
    check();
    if (await transfer(access, job, true, check) !== "match") throw new JobError("interrupted");
  }
  check();
  await target(access, job);
  check();
  save(user, job, { gitVerified: true, grantId: undefined }, true);
  await worker("cleanup", { id: job.id }).catch(() => undefined);
}

export async function execute(access: Access, job: Job) {
  const { user, session } = access;
  const abort = new AbortController();
  function check() {
    if (abort.signal.aborted || !activeSession(session)) throw new JobError("interrupted");
    if (job.state !== "queued" && !renew(user, job)) throw new JobError("interrupted");
  }
  const timer = setInterval(() => {
    try { check(); }
    catch {
      clearInterval(timer);
      abort.abort();
      void stop(access, job);
    }
  }, 3000);
  try {
    check();
    while (job.state === "queued" && !admit(user, job)) {
      const latest = jobById(user, job.id);
      if (latest.state !== "queued" || latest.version !== job.version) throw new JobError("stale");
      await delay(250, undefined, { signal: abort.signal });
      check();
    }
    if (!sameInstance(job, parseSource(job.source, instances()))) throw new JobError("source");
    if (job.state === "downloading" && !job.creatorHash &&
        (!job.checkedAt || Date.now() - job.checkedAt > snapshotMs)) throw new JobError("expired");
    if (job.state === "checking" && !job.creatorHash) {
      const snapshot = await preview(access, job);
      check();
      save(user, job, { state: "ready", snapshot, checkedAt: Date.now() }, false);
      return;
    }
    if (!job.gitVerified) await publish(access, job, check);
    check();
    if (job.history) await migrate(access, job, check, abort.signal);
    check();
    save(user, job, { state: "done" }, false);
  } catch (cause) {
    const conflict = cause instanceof OpenGitGrpcError && cause.code === status.ALREADY_EXISTS;
    const error = conflict ? "target" : cause instanceof JobError ? cause.reason : job.gitVerified ? "history" : "unavailable";
    const state = error === "target" || (job.repoId && error === "changed") ? "conflict" :
      job.creatorHash && !job.gitVerified ? "unknown" : "failed";
    if (renew(user, job)) save(user, job, { state, error, grantId: undefined }, false);
    else if (job.state === "queued") failQueued(user, job, error);
    if (state === "conflict") await worker("cleanup", { id: job.id }).catch(() => undefined);
  } finally { clearInterval(timer); }
}
