/**
 * [INPUT]: 实例管理员会话、运维状态查询或单项索引、备份、维护与任务操作。
 * [OUTPUT]: 与页面一致的脱敏状态、任务结果、维护报告或备份清单。
 * [POS]: 运维 BFF 逐次复核身份，写入校验同源 CSRF 和操作范围。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminOperations, projectOperationTask } from "@/lib/admin/operations";
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, pathPart, repoName, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody, stringField } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function invalid(request: Request) {
  return jsonFailure(request, 400, "BAD_REQUEST", "Invalid operations request.");
}

function repository(value: unknown) {
  if (typeof value !== "string") return null;
  if (value === "" || /^[a-f\d]{32}$/i.test(value)) return value.toLowerCase();
  const parts = value.split("/");
  return parts.length === 2 ? repoName(parts[0], parts[1]) : null;
}

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return invalid(request);
  try {
    return jsonSuccess(request, await loadAdminOperations(session.token, requestId(request)));
  } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search || request.headers.has("idempotency-key")) return invalid(request);
  const body = await objectBody(request, ["action", "repo", "all", "gc", "name", "id"], 16384);
  if (body instanceof Response) return body;
  const only = (...fields: string[]) => Object.keys(body).every(key => key === "action" || fields.includes(key));
  const id = requestId(request);
  try {
    const client = requestClient(request);
    switch (body.action) {
      case "rebuild-index": {
        const repo = repository(body.repo);
        if (!only("repo", "all") || repo === null || (body.all !== undefined && typeof body.all !== "boolean")
          || (repo === "") !== (body.all === true)) return invalid(request);
        return jsonSuccess(request, await client.rebuildSearchIndex(session.token, { repo, all: body.all === true }, id));
      }
      case "backup": {
        const name = typeof body.name === "string" && pathPart(body.name);
        if (!only("name") || !name) return invalid(request);
        return jsonSuccess(request, await client.createBackup(session.token, { name }, id), 201);
      }
      case "maintenance": {
        const repo = body.repo === undefined ? "" : repository(body.repo);
        if (!only("repo", "gc") || repo === null || (body.gc !== undefined && typeof body.gc !== "boolean")) return invalid(request);
        return jsonSuccess(request, await client.runMaintenance(session.token, { repo, gc: body.gc === true }, id));
      }
      case "cancel-task":
      case "retry-task": {
        if (!only("id") || !stringField(body.id, 64) || !body.id || body.id.includes("\0")) return invalid(request);
        const result = body.action === "cancel-task"
          ? await client.cancelPlatformTask(session.token, { id: body.id }, id)
          : await client.retryPlatformTask(session.token, { id: body.id }, id);
        return jsonSuccess(request, projectOperationTask(result));
      }
      default: return invalid(request);
    }
  } catch (error) { return upstreamFailure(request, error); }
}
