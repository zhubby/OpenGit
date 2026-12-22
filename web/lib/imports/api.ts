/**
 * [INPUT]: 固定任务操作、同源会话、请求键和预检摘要。
 * [OUTPUT]: 仅本人可见的导入报告、候选主体与凭证描述。
 * [POS]: 导入 API 核对凭证的平台和实例，拒绝在导入请求中夹带令牌、选项或任意 RPC。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { pathPart, upstreamFailure } from "@/lib/api/opengit";
import { branchName, objectBody } from "@/lib/api/validation";
import { actor, type Access } from "./access";
import { credentials, isId } from "./storage";
import { actionJob, createJob, digestOf, jobById, JobError, queuedJobs, recover, report, reports } from "./jobs";
import { instances } from "./instances";
import { owners, policy, supported } from "./policy";
import { parseSource, sameInstance } from "./source";
import { execute, stop } from "./runner";
import { importTaskPool } from "./task-pool";

function enqueue(access: Access, job: ReturnType<typeof jobById>) {
  const result = importTaskPool.enqueue(job.id, () => execute(access, job));
  // 数据库总量限制与任务池上限相同。极短的并发窗口下保留持久排队状态，下一次任务查询会重试入队。
  if (result === "full") return false;
  return true;
}

function schedule(access: Access) {
  for (const job of queuedJobs(access.user)) enqueue(access, job);
}

export async function dashboard(access: Access) {
  recover(access.user);
  schedule(access);
  const [eligible, enabled] = await Promise.all([owners(access), supported(access)]);
  return { jobs: reports(access.user), owners: eligible, instances: instances(), credentials: credentials(access.user), enabled };
}

export async function imports(request: Request, id?: string, operation?: string) {
  const invalid = () => jsonFailure(request, 400, "BAD_REQUEST", "Invalid import options.");
  try {
    const access = await actor(request);
    if (access instanceof Response) return access;
    const { user } = access;
    if (id !== undefined && !isId(id)) return invalid();
    recover(user);
    if (request.method === "GET") {
      return jsonSuccess(request, id ? { job: report(jobById(user, id)) } : await dashboard(access));
    }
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
      jobById(user, id);
      if (operation !== "cancel" && !await supported(access)) throw new JobError("unavailable", 503);
      result = actionJob(user, id, operation, body.version, String(body.digest || ""), key);
    } else {
      const body = await objectBody(request, ["source", "credentialId", "owner", "name", "branch", "history"]);
      if (body instanceof Response) return body;
      const parsed = typeof body.source === "string" ? parseSource(body.source, instances()) : null;
      const owner = typeof body.owner === "string" && pathPart(body.owner);
      const name = typeof body.name === "string" && pathPart(body.name);
      const { branch = "", history = false, credentialId = "" } = body;
      if (!parsed || !owner || !name || (branch !== "" && !branchName(branch)) || typeof history !== "boolean" ||
          credentialId !== "" && (!isId(credentialId) || !credentials(user).some(c => c.id === credentialId && sameInstance(c, parsed)))) return invalid();
      if (!await supported(access)) throw new JobError("unavailable", 503);
      result = createJob(user, { ...parsed, owner, name, branch, history, credentialId }, await policy(access, owner), key);
    }
    if (result.start) {
      if (operation === "cancel") await stop(access, result.job);
      else enqueue(access, result.job);
    }
    return jsonSuccess(request, { job: report(result.job) }, 202);
  } catch (error) {
    if (!(error instanceof JobError)) return upstreamFailure(request, error);
    return jsonFailure(request, error.status,
      error.status === 404 ? "NOT_FOUND" : error.status === 403 ? "FORBIDDEN" : error.status === 409 ? "CONFLICT" : "UPSTREAM_UNAVAILABLE",
      "Import request rejected.", error.status === 429 || error.status === 503);
  }
}
