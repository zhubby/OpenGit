/**
 * [INPUT]: Admin 会话、组织查询或新建组织资料。
 * [OUTPUT]: 脱敏组织摘要和名称游标，或由当前管理员拥有的新组织。
 * [POS]: 每次请求复核实例管理员权限，拒绝客户端注入身份或越界参数。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { projectOrganization } from "@/lib/access/contracts";
import { directoryName, directoryWrite, invalidDirectoryWrite, validDescription } from "@/lib/admin/directory-write";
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

export async function POST(request: Request) {
  return directoryWrite(request, ["name", "description"], async ({ token, id, body, client }) => {
    const name = directoryName(body.name);
    if (!name || !validDescription(body.description, 4096)) return invalidDirectoryWrite(request);
    const result = await client.createOrganization(token, { name, description: body.description }, id);
    return jsonSuccess(request, { organization: projectOrganization(result) }, 201);
  });
}
