/**
 * [INPUT]: 固定任务操作、同源会话、请求键和预检摘要。
 * [OUTPUT]: 仅本人可见的导入报告、候选主体与凭证描述，写入后唤醒平台调度器。
 * [POS]: 导入 API 核对凭证与实例授权，按字段报告校验错误，拒绝在导入请求中夹带令牌、选项或任意 RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { pathPart, upstreamFailure } from "@/lib/api/opengit";
import { branchName, objectBody } from "@/lib/api/validation";
import { actor, type Access } from "./access";
import { credentials, isId } from "./storage";
import { actionJob, activeReports, createJob, digestOf, failQueued, jobById, JobError, report } from "./jobs";
import { instanceAllowed, instances } from "./instances";
import { owners, policy, supported } from "./policy";
import { parseSource, sameInstance } from "./source";
import { stop } from "./runner";
import { importTaskPool, wakeImports } from "./scheduler";

export async function dashboard(access: Access) {
  const [eligible, enabled] = await Promise.all([owners(access), supported(access)]);
  const vault = credentials(access.user).filter(instanceAllowed);
  return { jobs: activeReports(access.user), owners: eligible, credentials: vault, enabled };
}

function platformTaskId(job: { id: string; version: number }) {
  return digestOf(["repository.import", job.id, job.version]).slice(0, 32);
}

async function enqueuePlatformImport(access: Access, job: { id: string; version: number }, requestKey: string) {
  return access.client.submitPlatformTask(access.session.token, {
    kind: "repository.import",
    taskId: platformTaskId(job),
    requestKey: `repository.import:${requestKey}:${job.version}`,
    payload: JSON.stringify({ job_id: job.id, account: access.user, version: job.version }),
  });
}

export async function imports(request: Request, id?: string, operation?: string) {
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid import options.");
  try {
    const access = await actor(request);
    if (access instanceof Response) return access;
    const { user } = access;
    if (id !== undefined && !isId(id)) return invalid();
    if (request.method === "GET" && !id) return jsonSuccess(request, await dashboard(access));
    if (request.method === "GET" && id) return jsonSuccess(request, { job: report(jobById(user, id)) });
    const header = request.headers.get("idempotency-key");
    if (!header || !/^[\x21-\x7e]{1,128}$/.test(header)) return invalid();
    const key = digestOf(header);
    let result;
    if (id) {
      if (operation !== "confirm" && operation !== "cancel" && operation !== "retry") return invalid();
      const body = await objectBody(request, operation === "confirm" ? ["version", "digest"] : ["version"]);
      if (body instanceof Response) return body;
      if (typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 1 ||
          operation === "confirm" && (typeof body.digest !== "string" || !/^[a-f0-9]{64}$/.test(body.digest))) return invalid();
      const job = jobById(user, id);
      if (operation !== "cancel" && !instanceAllowed(job)) return jsonFailure(request, 400, "IMPORT_HTTP_DISABLED", "HTTP instance not enabled.");
      if (operation !== "cancel" && !await supported(access)) throw new JobError("unavailable", 503);
      result = actionJob(user, id, operation, body.version, String(body.digest || ""), key, access.session);
    } else {
      const body = await objectBody(request, ["source", "credentialId", "owner", "name", "branch", "history"]);
      if (body instanceof Response) return body;
      const vault = credentials(user);
      const owner = typeof body.owner === "string" && pathPart(body.owner);
      const name = typeof body.name === "string" && pathPart(body.name);
      const { branch = "", history = false, credentialId = "" } = body;
      if (typeof history !== "boolean" || !isId(credentialId) && credentialId !== "") return invalid();
      const credential = vault.find(row => row.id === credentialId);
      if (credential && !instanceAllowed(credential)) return jsonFailure(request, 400, "IMPORT_HTTP_DISABLED", "HTTP instance not enabled.");
      const parsed = typeof body.source === "string" ? parseSource(body.source, instances(vault)) : null;
      if (credentialId && (!credential || !sameInstance(credential, parsed))) {
        return jsonFailure(request, 400, "IMPORT_CREDENTIAL_MISMATCH", "Source and credential do not match.");
      }
      if (!parsed) return jsonFailure(request, 400, "IMPORT_SOURCE_INVALID", "Invalid source repository.");
      if (!owner) return jsonFailure(request, 400, "IMPORT_OWNER_INVALID", "Invalid destination owner.");
      if (!name) return jsonFailure(request, 400, "IMPORT_NAME_INVALID", "Invalid destination name.");
      if (branch !== "" && !branchName(branch)) return jsonFailure(request, 400, "IMPORT_BRANCH_INVALID", "Invalid default branch.");
      if (!await supported(access)) throw new JobError("unavailable", 503);
      result = createJob(user, { ...parsed, owner, name, branch, history, credentialId }, await policy(access, owner), key, access.session);
    }
    if (operation === "cancel" && result.start) {
      // 只有本人取消成功后才撤销对应 Rust 任务。旧执行者失去租约时不能撤掉新版本。
      importTaskPool.cancel(result.job.id);
      const previousVersion = Math.max(1, result.job.version - 1);
      await access.client.cancelPlatformTask(access.session.token, {
        id: platformTaskId({ id: result.job.id, version: previousVersion }),
      }).catch(() => undefined);
      await stop(access, result.job);
    } else if (result.job.state === "queued") {
      try {
        await enqueuePlatformImport(access, result.job, key);
      } catch (error) {
        failQueued(user, result.job, "unavailable");
        throw error;
      }
      wakeImports();
    }
    return jsonSuccess(request, { job: report(result.job) }, 202);
  } catch (error) {
    if (!(error instanceof JobError)) return upstreamFailure(request, error);
    return jsonFailure(request, error.status,
      error.status === 404 ? "NOT_FOUND" : error.status === 403 ? "FORBIDDEN" : error.status === 409 ? "CONFLICT" : "UPSTREAM_UNAVAILABLE",
      "Import request rejected.", error.status === 429 || error.status === 503);
  }
}
