/**
 * [INPUT]: 固定任务操作、同源会话、请求键和预检摘要。
 * [OUTPUT]: 本人进行中的任务或最近 50 条导入报告、候选主体与凭证描述，按入队身份提交和取消平台任务。
 * [POS]: 导入 API 核对实时来源许可、凭证与来源实例是否匹配，按字段报告校验错误，拒绝在导入请求中夹带令牌、选项或任意 RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { importAllowed } from "@/lib/admin/web-deployment";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { pathPart, upstreamFailure } from "@/lib/api/opengit";
import { branchName, objectBody } from "@/lib/api/validation";
import { actor, type Access } from "./access";
import { credentials, isId } from "./storage";
import { actionJob, reports, createJob, digestOf, failQueued, jobById, JobError, report, type Job } from "./jobs";
import { instances } from "./instances";
import { owners, policy, supported } from "./policy";
import { isCanonicalInstance, parseSource, sameInstance } from "./source";
import { stop } from "./runner";
import { wakeImports } from "./scheduler";

export async function dashboard(access: Access, activeOnly = false) {
  const [eligible, enabled] = await Promise.all([owners(access), supported(access)]);
  const vault = credentials(access.user).filter(isCanonicalInstance);
  return { jobs: reports(access.user, activeOnly), owners: eligible, credentials: vault, enabled };
}

async function enqueuePlatformImport(access: Access, job: Job, requestKey: string) {
  return access.client.submitPlatformTask(access.session.token, {
    kind: "repository.import",
    taskId: job.platformId,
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
    let result: { job: Job; start: boolean; cancelId?: string };
    if (id) {
      if (operation !== "confirm" && operation !== "cancel" && operation !== "retry") return invalid();
      const body = await objectBody(request, operation === "confirm" ? ["version", "digest"] : ["version"]);
      if (body instanceof Response) return body;
      if (typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 1 ||
          operation === "confirm" && (typeof body.digest !== "string" || !/^[a-f0-9]{64}$/.test(body.digest))) return invalid();
      if (operation !== "cancel") {
        const job = jobById(user, id);
        if (!isCanonicalInstance(job)) return invalid();
        if (!importAllowed(job.instance)) throw new JobError("forbidden", 403);
        if (!await supported(access)) throw new JobError("unavailable", 503);
      }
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
      const parsed = typeof body.source === "string" ? parseSource(body.source, instances(vault)) : null;
      if (credentialId && (!credential || !sameInstance(credential, parsed))) {
        return jsonFailure(request, 400, "IMPORT_CREDENTIAL_MISMATCH", "Source and credential do not match.");
      }
      if (!parsed) return jsonFailure(request, 400, "IMPORT_SOURCE_INVALID", "Invalid source repository.");
      if (!importAllowed(parsed.instance)) throw new JobError("forbidden", 403);
      if (!owner) return jsonFailure(request, 400, "IMPORT_OWNER_INVALID", "Invalid destination owner.");
      if (!name) return jsonFailure(request, 400, "IMPORT_NAME_INVALID", "Invalid destination name.");
      if (branch !== "" && !branchName(branch)) return jsonFailure(request, 400, "IMPORT_BRANCH_INVALID", "Invalid default branch.");
      if (!await supported(access)) throw new JobError("unavailable", 503);
      result = createJob(user, { ...parsed, owner, name, branch, history, credentialId }, await policy(access, owner), key, access.session);
    }
    if (operation === "cancel") {
      // 仅首次取消停止本地进程。同键重放可补发原平台取消，不能取消后续核验任务。
      await Promise.all([
        result.start && stop(access, result.job),
        result.cancelId && access.client.cancelPlatformTask(access.session.token, { id: result.cancelId }),
      ]);
    } else if (result.start && result.job.state === "queued") {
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
