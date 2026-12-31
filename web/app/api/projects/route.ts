/**
 * [INPUT]: 当前个人或组织项目查询、创建参数。
 * [OUTPUT]: 按末项 cursor 续页的项目列表或新项目。
 * [POS]: Project CRUD 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { projectCounter } from "@/lib/opengit/contracts";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const query = new URL(request.url).searchParams;
  const allowed = new Set(["owner", "after", "limit", "closed"]);
  const after = strictNonNegativeInt(query.get("after") ?? "0");
  const limit = strictNonNegativeInt(query.get("limit") ?? "50");
  const closed = query.get("closed") ?? "0";
  if ([...query.keys()].some(key => !allowed.has(key) || query.getAll(key).length !== 1)
    || after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)
    || !["0", "1"].includes(closed)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid project query.");
  }
  try {
    const result = await requestClient(request).listProjects(session.token, {
      owner: query.get("owner") ?? "", after, limit, closed: closed === "1",
    }, requestId(request));
    const projects = Array.isArray(result.projects) ? result.projects : [];
    const next = projectCounter(projects.at(-1)?.cursor);
    return jsonSuccess(request, { projects, next });
  } catch (error) {
    return upstreamFailure(request, error);
  }
}
export async function POST(request: Request) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid project body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; const validName = typeof body.name === "string" && /^(?=.{1,80}$)[A-Za-z0-9][A-Za-z0-9._-]*$/.test(body.name) && !body.name.endsWith(".") && !body.name.includes(".."); if (typeof body.owner !== "string" || !validName || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.owner) || (body.description !== undefined && typeof body.description !== "string")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid project body."); try { return jsonSuccess(request, { project: await requestClient(request).createProject(session.token, { owner: body.owner, name: body.name, description: body.description ?? "" }, requestId(request)) }, 201); } catch (error) { return upstreamFailure(request, error); } }
