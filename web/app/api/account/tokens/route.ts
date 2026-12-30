/**
 * [INPUT]: 当前完整个人会话、令牌规格和令牌 ID。
 * [OUTPUT]: 令牌元数据，创建时仅返回一次明文令牌。
 * [POS]: PAT 与服务令牌管理 BFF，禁止把明文写入持久会话。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
import { requireSession } from "@/lib/api/opengit";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
const project = (value: Record<string, unknown>) => ({ id: String(value.id ?? ""), repo: String(value.repo ?? ""), role: String(value.role ?? "0"), expires: String(value.expires ?? "0"), service: value.service === true, name: String(value.name ?? ""), lastUsed: String(value.lastUsed ?? value.last_used ?? "0"), scopes: Array.isArray(value.scopes) ? value.scopes.map(String) : [] });
export async function GET(request: Request) { const session = await requireSession(request); if (!isSession(session)) return session; try { const result = await requestClient(request).listTokens(session.token, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { tokens: Array.isArray(result.tokens) ? result.tokens.map(value => project(value as Record<string, unknown>)) : [] }); } catch (error) { return upstreamFailure(request, error); } }
export async function POST(request: Request) {
  const denied = await csrfFailure(request); if (denied) return denied; const session = await requireSession(request); if (!isSession(session)) return session;
  let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid token body."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid token body."); const body = value as Record<string, unknown>;
  const allowed = ["repo", "role", "ttl", "service", "name", "scopes"]; if (Object.keys(body).some(key => !allowed.includes(key)) || typeof body.repo !== "string" || typeof body.role !== "string" || !/^[1-5]$/.test(body.role) || typeof body.ttl !== "string" || !/^(?:0|[1-9]\d{0,18})$/.test(body.ttl) || typeof body.service !== "boolean" || typeof body.name !== "string" || body.name.length > 120 || !Array.isArray(body.scopes) || body.scopes.some(value => typeof value !== "string" || value.length > 80)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid token body.");
  try { const result = await requestClient(request).mintToken(session.token, body, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { token: String(result.token ?? ""), id: String(result.id ?? ""), expires: String(result.expires ?? "0"), service: body.service === true }, 201); } catch (error) { return upstreamFailure(request, error); }
}
export async function DELETE(request: Request) {
  const denied = await csrfFailure(request); if (denied) return denied; const session = await requireSession(request); if (!isSession(session)) return session; const id = new URL(request.url).searchParams.get("id");
  if (!id || !/^[a-f0-9]{32}$/.test(id)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid token id."); try { await requestClient(request).revokeToken(session.token, { id }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } catch (error) { return upstreamFailure(request, error); }
}
