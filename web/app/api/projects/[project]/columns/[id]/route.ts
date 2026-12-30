/**
 * [INPUT]: 项目列 ID 和版本化更新或删除参数。
 * [OUTPUT]: 更新列或 204。
 * [POS]: Project column 单项 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ project: string; id: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project, id } = await context.params; let value: unknown; try { value = await readJsonBody(request, 4096); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid column body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if ((body.name !== undefined && typeof body.name !== "string") || (body.position !== undefined && typeof body.position !== "string")) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid column body."); try { return jsonSuccess(request, { column: await requestClient(request).updateProjectColumn(session.token, { project, id, ...(body.name !== undefined ? { name: body.name } : {}), ...(body.position !== undefined ? { position: body.position } : {}) }, request.headers.get("x-request-id") ?? undefined) }); } catch (error) { return upstreamFailure(request, error); } }
export async function DELETE(request: Request, context: { params: Promise<{ project: string; id: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project, id } = await context.params; try { await requestClient(request).deleteProjectColumn(session.token, { project, id }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } catch (error) { return upstreamFailure(request, error); } }
