/**
 * [INPUT]: 保存查询名称和有界的不透明分页游标。
 * [OUTPUT]: 按当前权限执行的统一资源结果和站内深链。
 * [POS]: 保存查询运行 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { projectResources } from "@/lib/search/resources";
import { webDataMode } from "@/lib/opengit/data-source";
import { GET as searchGet } from "@/app/api/search/route";
import { getFixtureSavedSearch } from "@/lib/search/saved-fixtures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function namePart(value: string): string | null { return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) ? value : null; }
export async function POST(request: Request, context: { params: Promise<{ name: string }> }) {
  const name = namePart((await context.params).name); if (!name) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid saved search name.");
  let body: unknown = {};
  try { body = await readJsonBody(request); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");
  const { cursor = "", limit: rawLimit = 50 } = body as Record<string, unknown>;
  const limit = typeof rawLimit === "string" || typeof rawLimit === "number" ? strictNonNegativeInt(String(rawLimit)) : null;
  if (!limit || Number(limit) < 1 || Number(limit) > 200 || typeof cursor !== "string" || Buffer.byteLength(cursor) > 4096 || /[\u0000-\u001f\u007f]/.test(cursor)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid pagination.");
  }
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
    const client = requestClient(request);
    const id = request.headers.get("x-request-id") ?? undefined;
    const response = await client.runSavedResourcesSearch(session.token, { name, cursor, limit }, id);
    // 统一资源的代码命中仅返回 blob。读取保存的引用来构造非默认分支链接。
    const containsCode = Array.isArray(response.results) && response.results.some(item => item.kind === "code");
    const saved = containsCode ? await client.getSavedSearch(session.token, { name }, id) : undefined;
    const conditions = saved?.resources as { revision?: string } | undefined;
    const page = projectResources(response, conditions?.revision ?? "");
    return jsonSuccess(request, page, 200, page.cursor ? { nextCursor: page.cursor } : undefined);
  } catch (error) { return upstreamFailure(request, error); }
}
