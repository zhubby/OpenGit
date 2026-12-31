/**
 * [INPUT]: 已认证仓库查询或同源建仓表单。
 * [OUTPUT]: 真实仓库分页或支持幂等键的创建结果，游标与版本保持字符串。
 * [POS]: ListRepositories/CreateRepository 显式 BFF 边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, requestId } from "@/lib/api/errors";
import { isSession, pathPart, projectRepository, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { branchName, objectBody, stringField } from "@/lib/api/validation";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const url = new URL(request.url); const allowed = new Set(["after", "limit", "query"]); for (const key of url.searchParams.keys()) if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown query parameter.");
  const afterRaw = url.searchParams.get("after"); const after = afterRaw === null ? "0" : strictNonNegativeInt(afterRaw); if (after === null) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid after cursor.");
  const limitRaw = url.searchParams.get("limit"); const limit = limitRaw === null ? "50" : strictNonNegativeInt(limitRaw); if (limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid limit.");
  try { const result = await requestClient(request).listRepositories(session.token, { after, limit, query: url.searchParams.get("query") ?? "", deleted: false }, requestId(request)); const rawRepositories = Array.isArray(result.repositories) ? result.repositories : []; const repositories = rawRepositories.map(projectRepository); const nextAfter = repositories.length ? String((rawRepositories[rawRepositories.length - 1] as Record<string, unknown>).cursor ?? "") : undefined; return jsonSuccess(request, { repositories }, 200, nextAfter ? { nextAfter } : undefined); } catch (error) { return upstreamFailure(request, error); }
}

export async function POST(request: Request) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  const key = request.headers.get("idempotency-key");
  if (new URL(request.url).search || (key !== null && !/^[\x20-\x7e]{1,128}$/.test(key))) return jsonFailure(request, 400, "BAD_REQUEST", "Unsupported creation options.");
  const session = await requireSession(request); if (!isSession(session)) return session;
  const body = await objectBody(request, ["owner", "name", "description", "branch", "public", "readme"]);
  if (body instanceof Response) return body;
  if (typeof body.owner !== "string" || !pathPart(body.owner) || typeof body.name !== "string" || !pathPart(body.name)
    || !stringField(body.description) || !branchName(body.branch) || typeof body.public !== "boolean" || typeof body.readme !== "boolean") {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository fields.");
  }
  try {
    const repository = await requestClient(request).createRepository(session.token, body, requestId(request), key ?? undefined);
    return jsonSuccess(request, { repository: projectRepository(repository) }, 201);
  } catch (error) { return upstreamFailure(request, error); }
}
