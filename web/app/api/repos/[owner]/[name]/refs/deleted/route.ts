/**
 * [INPUT]: 仓库路径。
 * [OUTPUT]: 可恢复引用列表。
 * [POS]: ListDeletedRefs 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); try { const result = await requestClient(request).listDeletedRefs(session.token, { repo }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { refs: Array.isArray(result.refs) ? result.refs.map(value => { const row = value as Record<string, unknown>; return { name: String(row.name ?? ""), oid: String(row.oid ?? ""), expires: String(row.expires ?? "0") }; }) : [] }); } catch (error) { return upstreamFailure(request, error); } }
