/**
 * [INPUT]: 提交应用或回滚动作。
 * [OUTPUT]: 新提交 OID。
 * [POS]: ApplyCommit 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid apply body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.branch !== "string" || typeof body.oid !== "string" || typeof body.expected !== "string" || (body.revert !== undefined && typeof body.revert !== "boolean")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid apply body."); try { return jsonSuccess(request, { commit: await requestClient(request).applyCommit(session.token, { repo, branch: body.branch, oid: body.oid, expected: body.expected, revert: body.revert === true }, request.headers.get("x-request-id") ?? undefined) }); } catch (error) { return upstreamFailure(request, error); } }
