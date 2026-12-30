/**
 * [INPUT]: 管理员服务令牌预备轮换和确认回执。
 * [OUTPUT]: 一次性新令牌或轮换状态。
 * [POS]: ServiceTokenRotation 固定 Admin BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(request: Request) { const csrf = await csrfFailure(request); if (csrf) return csrf; const session = await requireAdministrator(request); if (!isSession(session)) return session; let value: unknown; try { value = await readJsonBody(request, 16384); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid service token body."); } const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; try { const client = requestClient(request); if (body.action === "prepare" && typeof body.id === "string" && typeof body.ttl === "string" && /^\d+$/.test(body.ttl)) return jsonSuccess(request, await client.prepareServiceTokenRotation(session.token, { id: body.id, ttl: body.ttl }, request.headers.get("x-request-id") ?? undefined)); if (body.action === "rotate" && body.rotation && typeof body.rotation === "object") { await client.rotateServiceToken(session.token, { rotation: body.rotation }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } return jsonFailure(request, 400, "BAD_REQUEST", "Invalid service token operation."); } catch (error) { return upstreamFailure(request, error); } }
