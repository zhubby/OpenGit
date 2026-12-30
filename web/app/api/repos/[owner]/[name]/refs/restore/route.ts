/**
 * [INPUT]: 删除引用的名称、目标提交和期望值。
 * [OUTPUT]: 恢复后的提交 OID。
 * [POS]: RestoreRef 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid restore body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.name !== "string" || typeof body.target !== "string" || typeof body.expected !== "string") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid restore body."); try { return jsonSuccess(request, { commit: await requestClient(request).restoreRef(session.token, { repo, name: body.name, target: body.target, expected: body.expected }, request.headers.get("x-request-id") ?? undefined) }); } catch (error) { return upstreamFailure(request, error); } }
