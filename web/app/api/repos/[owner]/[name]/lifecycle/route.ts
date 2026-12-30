/**
 * [INPUT]: 仓库生命周期动作和确认文本。
 * [OUTPUT]: 删除、恢复或彻底清除的状态。
 * [POS]: DeleteRepository/RestoreRepository/PurgeRepository 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, projectRepository, repoName, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ owner: string; name: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { owner, name } = await context.params; const repo = repoName(owner, name); if (!repo) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid repository path."); let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid lifecycle body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.action !== "string" || !["delete", "restore", "purge"].includes(body.action) || body.confirm !== repo) return jsonFailure(request, 400, "BAD_REQUEST", "Type the repository name to confirm."); try { if (body.action === "delete") { await requestClient(request).deleteRepository(session.token, { repo }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } if (body.action === "restore") return jsonSuccess(request, { repository: projectRepository(await requestClient(request).restoreRepository(session.token, { repo }, request.headers.get("x-request-id") ?? undefined)) }); await requestClient(request).purgeRepository(session.token, { repo }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } catch (error) { return upstreamFailure(request, error); } }
