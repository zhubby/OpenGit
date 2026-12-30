/**
 * [INPUT]: 项目迭代查询或创建参数。
 * [OUTPUT]: 迭代列表或新迭代。
 * [POS]: Project iteration 固定 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requireSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ project: string }> }) { const session = await requireSession(request); if (!isSession(session)) return session; const { project } = await context.params; try { const result = await requestClient(request).listProjectIterations(session.token, { project }); return jsonSuccess(request, { iterations: Array.isArray(result.iterations) ? result.iterations : [] }); } catch (error) { return upstreamFailure(request, error); } }
export async function POST(request: Request, context: { params: Promise<{ project: string }> }) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireSession(request); if (!isSession(session)) return session; const { project } = await context.params; let value: unknown; try { value = await readJsonBody(request, 4096); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid iteration body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; if (typeof body.name !== "string" || typeof body.start !== "string" || typeof body.end !== "string" || !/^\d+$/.test(body.start) || !/^\d+$/.test(body.end)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid iteration body."); try { return jsonSuccess(request, { iteration: await requestClient(request).createProjectIteration(session.token, { project, name: body.name, start: body.start, end: body.end }, request.headers.get("x-request-id") ?? undefined) }, 201); } catch (error) { return upstreamFailure(request, error); } }
