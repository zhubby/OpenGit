/**
 * [INPUT]: 保存查询名称和可选分页游标。
 * [OUTPUT]: 按当前权限执行的统一资源结果。
 * [POS]: 保存查询运行 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { webDataMode } from "@/lib/opengit/data-source";
import { GET as searchGet } from "@/app/api/search/route";
import { getFixtureSavedSearch } from "@/lib/search/saved-fixtures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function namePart(value: string): string | null { return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) ? value : null; }
export async function POST(request: Request, context: { params: Promise<{ name: string }> }) {
  const name = namePart((await context.params).name); if (!name) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid saved search name.");
  let body: unknown = {};
  try { body = await request.json(); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "A valid JSON body is required."); }
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const cursor = typeof value.cursor === "string" ? value.cursor : "";
  const limit = typeof value.limit === "string" ? strictNonNegativeInt(value.limit) : typeof value.limit === "number" && Number.isInteger(value.limit) ? String(value.limit) : "50";
  if (limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200) || cursor && strictNonNegativeInt(cursor) === null) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");
  if (webDataMode() === "fixtures") {
    const search = getFixtureSavedSearch(name); if (!search) return jsonFailure(request, 404, "NOT_FOUND", "Saved search not found.");
    const params = new URLSearchParams({ query: search.resources.query, limit, ...(cursor ? { cursor } : {}) });
    for (const repo of search.resources.repos) params.append("repo", repo);
    for (const kind of (search.resources.kinds.length ? search.resources.kinds : ["repository", "code"])) params.append("kind", kind);
    if (search.resources.revision) params.set("revision", search.resources.revision);
    if (search.resources.path) params.set("path", search.resources.path);
    const response = await searchGet(new Request(new URL(`/api/search?${params}`, request.url)));
    return response;
  }
  const session = await requireSession(request); if (!isSession(session)) return session;
  try {
    const response = await requestClient(request).runSavedResourcesSearch(session.token, { name, cursor, limit }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { results: Array.isArray(response.results) ? response.results : [], next: String(response.nextCursor ?? response.next_cursor ?? ""), cursor: String(response.nextCursor ?? response.next_cursor ?? ""), truncated: Boolean(response.truncated), partial: Boolean(response.partial), indexLag: Boolean(response.indexLag ?? response.index_lag) });
  } catch (error) { return upstreamFailure(request, error); }
}
