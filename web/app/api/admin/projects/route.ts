/**
 * [INPUT]: Admin 会话、项目筛选或指定所有者的新建项目资料。
 * [OUTPUT]: 脱敏项目摘要和数值游标，或新建的项目摘要。
 * [POS]: 每次请求复核实例管理员权限，限制分页大小。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, pathPart, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { directoryName, directoryWrite, invalidDirectoryWrite, validDescription } from "@/lib/admin/directory-write";
import { loadAdminProjects, projectAdminProject } from "@/lib/admin/data";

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

export async function POST(request: Request) {
  return directoryWrite(request, ["owner", "name", "description"], async ({ token, id, body, client }) => {
    const name = directoryName(body.name);
    const owner = directoryName(body.owner);
    if (!owner || !name || !validDescription(body.description, 8192)) return invalidDirectoryWrite(request);
    const result = await client.adminCreateProject(token, { owner, name, description: body.description }, id);
    return jsonSuccess(request, { project: projectAdminProject(result) }, 201);
  });
}
