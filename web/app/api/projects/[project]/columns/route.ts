/**
 * [INPUT]: 项目列创建或列目录。
 * [OUTPUT]: 看板列列表或新列。
 * [POS]: Project column 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ project: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { project } = await context.params; try { const result = await requestClient(request).listProjectColumns(session.token, { project }); return jsonSuccess(request, { columns: Array.isArray(result.columns) ? result.columns : [] }); } catch (error) { return upstreamFailure(request, error); } }
export async function POST(request: Request, context: { params: Promise<{ project: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project } = await context.params; let value: unknown; try { value = await readJsonBody(request, 4096); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid column body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 160) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid column name."); try { return jsonSuccess(request, { column: await requestClient(request).createProjectColumn(session.token, { project, name: body.name }, request.headers.get("x-request-id") ?? undefined) }, 201); } catch (error) { return upstreamFailure(request, error); } }
