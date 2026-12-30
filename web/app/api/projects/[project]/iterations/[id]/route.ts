/**
 * [INPUT]: 项目迭代 ID、版本和修改或删除参数。
 * [OUTPUT]: 更新迭代或 204。
 * [POS]: Project iteration 单项 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ project: string; id: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project, id } = await context.params; let value: unknown; try { value = await readJsonBody(request, 4096); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid iteration body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.version !== "string" || !/^\d+$/.test(body.version)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid iteration version."); try { return jsonSuccess(request, { iteration: await requestClient(request).updateProjectIteration(session.token, { project, id, version: body.version, ...(body.name !== undefined ? { name: body.name } : {}), ...(body.start !== undefined ? { start: body.start } : {}), ...(body.end !== undefined ? { end: body.end } : {}) }, request.headers.get("x-request-id") ?? undefined) }); } catch (error) { return upstreamFailure(request, error); } }
export async function DELETE(request: Request, context: { params: Promise<{ project: string; id: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project, id } = await context.params; try { await requestClient(request).deleteProjectIteration(session.token, { project, id }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } catch (error) { return upstreamFailure(request, error); } }
