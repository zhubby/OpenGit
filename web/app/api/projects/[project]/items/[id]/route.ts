/**
 * [INPUT]: 看板卡片 ID 和位置、备注、迭代更新或删除。
 * [OUTPUT]: 更新卡片或 204。
 * [POS]: Project item 单项 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ project: string; id: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project, id } = await context.params; let value: unknown; try { value = await readJsonBody(request, 4096); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid item body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (Object.values(body).some(value => typeof value !== "string" && value !== null)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid item body."); try { return jsonSuccess(request, { item: await requestClient(request).updateProjectItem(session.token, { project, id, ...(body.column !== undefined ? { column: body.column } : {}), ...(body.note !== undefined ? { note: body.note } : {}), ...(body.position !== undefined ? { position: body.position } : {}), ...(body.iteration !== undefined ? { iteration: body.iteration } : {}) }, request.headers.get("x-request-id") ?? undefined) }); } catch (error) { return upstreamFailure(request, error); } }
export async function DELETE(request: Request, context: { params: Promise<{ project: string; id: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project, id } = await context.params; try { await requestClient(request).deleteProjectItem(session.token, { project, id }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } catch (error) { return upstreamFailure(request, error); } }
