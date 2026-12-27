/**
 * [INPUT]: Admin 会话及项目目录筛选参数。
 * [OUTPUT]: 脱敏项目摘要和数值游标。
 * [POS]: 每次请求复核实例管理员权限，限制分页大小。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminProjects } from "@/lib/admin/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const params = new URL(request.url).searchParams;
  const unknown = [...params.keys()].filter(key => !["owner", "q", "after", "limit", "closed"].includes(key));
  const after = params.get("after") ?? "0";
  const limit = params.get("limit");
  const owner = params.get("owner") ?? "";
  const closed = params.get("closed") ?? "0";
  if (unknown.length || [...params.keys()].some(key => params.getAll(key).length !== 1) || !strictNonNegativeInt(after) || (limit && (!strictNonNegativeInt(limit) || Number(limit) < 1 || Number(limit) > 200)) || (owner && !pathPart(owner)) || (params.get("q")?.length ?? 0) > 200 || !["0", "1"].includes(closed)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid project query.");
  try { return jsonSuccess(request, await loadAdminProjects(session.token, { owner, query: params.get("q") ?? "", after, limit: limit ? Number(limit) : 30, includeClosed: closed === "1" }, request.headers.get("x-request-id") ?? undefined)); }
  catch (error) { return upstreamFailure(request, error); }
}
