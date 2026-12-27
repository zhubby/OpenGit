/**
 * [INPUT]: Admin 会话及组织目录查询参数。
 * [OUTPUT]: 脱敏组织摘要和名称游标。
 * [POS]: 每次请求复核实例管理员权限，拒绝客户端注入身份或越界参数。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { loadAdminOrganizations } from "@/lib/admin/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const params = new URL(request.url).searchParams;
  const unknown = [...params.keys()].filter(key => !["q", "after", "limit"].includes(key));
  const after = params.get("after") ?? "";
  const limit = params.get("limit");
  if (unknown.length || [...params.keys()].some(key => params.getAll(key).length !== 1) || (limit && (!strictNonNegativeInt(limit) || Number(limit) < 1 || Number(limit) > 200)) || (after && !pathPart(after)) || (params.get("q")?.length ?? 0) > 200) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid organization query.");
  try { return jsonSuccess(request, await loadAdminOrganizations(session.token, { query: params.get("q") ?? "", after, limit: limit ? Number(limit) : 30 }, request.headers.get("x-request-id") ?? undefined)); }
  catch (error) { return upstreamFailure(request, error); }
}
