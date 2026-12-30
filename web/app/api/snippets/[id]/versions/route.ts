/**
 * [INPUT]: 片段 ID、仓库作用域和分页游标。
 * [OUTPUT]: 片段历史版本摘要。
 * [POS]: Snippet history BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { id } = await context.params; const query = new URL(request.url).searchParams; if (!query.get("repo")) return jsonFailure(request, 400, "BAD_REQUEST", "Repository is required."); try { const result = await requestClient(request).listSnippetVersions(session.token, { repo: query.get("repo"), id, after: query.get("after") ?? "0", limit: query.get("limit") ?? "50" }); return jsonSuccess(request, { versions: Array.isArray(result.snippets) ? result.snippets : [] }); } catch (error) { return upstreamFailure(request, error); } }
