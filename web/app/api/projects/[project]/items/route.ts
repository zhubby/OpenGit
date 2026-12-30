/**
 * [INPUT]: 看板卡片查询或新增仓库议题卡片。
 * [OUTPUT]: 卡片列表或新卡片。
 * [POS]: Project items 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ project: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { project } = await context.params; const query = new URL(request.url).searchParams; try { const result = await requestClient(request).listProjectItems(session.token, { project, column: query.get("column") ?? "0", after: query.get("after") ?? "0", limit: query.get("limit") ?? "100", ...(query.get("iteration") ? { iteration: query.get("iteration") } : {}) }); return jsonSuccess(request, { items: Array.isArray(result.items) ? result.items : [] }); } catch (error) { return upstreamFailure(request, error); } }
export async function POST(request: Request, context: { params: Promise<{ project: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project } = await context.params; let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid item body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.repo !== "string" || typeof body.number !== "string" || typeof body.column !== "string") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid item body."); try { return jsonSuccess(request, { item: await requestClient(request).addProjectItem(session.token, { project, repo: body.repo, number: body.number, column: body.column, note: typeof body.note === "string" ? body.note : "", iteration: typeof body.iteration === "string" ? body.iteration : "0" }, request.headers.get("x-request-id") ?? undefined) }, 201); } catch (error) { return upstreamFailure(request, error); } }
