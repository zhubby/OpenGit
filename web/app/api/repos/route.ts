/**
 * [INPUT]: Authenticated repository page query.
 * [OUTPUT]: Redacted repository list with decimal cursor.
 * [POS]: Repository list BFF route.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, projectRepository, requireSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const session = await requireSession(request); if (!isSession(session)) return session;
  const url = new URL(request.url); const allowed = new Set(["after", "limit", "query"]); for (const key of url.searchParams.keys()) if (!allowed.has(key)) return jsonFailure(request, 400, "BAD_REQUEST", "Unknown query parameter.");
  const afterRaw = url.searchParams.get("after"); const after = afterRaw === null ? "0" : strictNonNegativeInt(afterRaw); if (after === null) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid after cursor.");
  const limitRaw = url.searchParams.get("limit"); const limit = limitRaw === null ? "50" : strictNonNegativeInt(limitRaw); if (limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid limit.");
  try { const result = await requestClient(request).listRepositories(session.token, { after, limit, query: url.searchParams.get("query") ?? "", deleted: false }, request.headers.get("x-request-id") ?? undefined); const rawRepositories = Array.isArray(result.repositories) ? result.repositories : []; const repositories = rawRepositories.map(projectRepository); const nextAfter = repositories.length ? String((rawRepositories[rawRepositories.length - 1] as Record<string, unknown>).cursor ?? "") : undefined; return jsonSuccess(request, { repositories }, 200, nextAfter ? { nextAfter } : undefined); } catch (error) { return upstreamFailure(request, error); }
}
