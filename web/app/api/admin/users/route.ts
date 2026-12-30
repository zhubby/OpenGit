/**
 * [INPUT]: 实例管理员会话、用户查询分页和停用状态变更。
 * [OUTPUT]: 脱敏用户目录或 204 状态。
 * [POS]: Admin 用户控制 BFF，始终重新验证管理员身份。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess, noContent } from "@/lib/api/errors";
import { isSession, requestClient, strictNonNegativeInt, upstreamFailure } from "@/lib/api/opengit";
import { requireAdministrator } from "@/lib/admin/api";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
const project = (value: Record<string, unknown>) => ({ login: String(value.login ?? ""), display: String(value.display ?? ""), disabled: value.disabled === true, admin: value.admin === true, avatarSeed: String(value.avatarSeed ?? value.avatar_seed ?? "") });
export async function GET(request: Request) {
  const session = await requireAdministrator(request); if (!isSession(session)) return session;
  const query = new URL(request.url).searchParams; const after = strictNonNegativeInt(query.get("after") ?? "0"); const limit = strictNonNegativeInt(query.get("limit") ?? "50"); const q = query.get("q") ?? "";
  if (after === null || limit === null || BigInt(limit) < BigInt(1) || BigInt(limit) > BigInt(200) || q.length > 200 || [...query.keys()].some(key => !["after", "limit", "q"].includes(key))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid user query.");
  try { const result = await requestClient(request).listUsers(session.token, { after, limit, query: q, deleted: false }, request.headers.get("x-request-id") ?? undefined); return jsonSuccess(request, { users: Array.isArray(result.users) ? result.users.map(value => project(value as Record<string, unknown>)) : [] }, 200, { nextAfter: after }); } catch (error) { return upstreamFailure(request, error); }
}
export async function PATCH(request: Request) {
  const denied = await csrfFailure(request); if (denied) return denied;
  const session = await requireAdministrator(request); if (!isSession(session)) return session;
  let value: unknown; try { value = await readJsonBody(request, 8192); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid user body."); }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value as object).some(key => !["login", "disabled"].includes(key))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid user body.");
  const body = value as Record<string, unknown>; if (typeof body.login !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.login) || typeof body.disabled !== "boolean") return jsonFailure(request, 400, "BAD_REQUEST", "Invalid user body.");
  try { await requestClient(request).setDisabled(session.token, { login: body.login, disabled: body.disabled }, request.headers.get("x-request-id") ?? undefined); return noContent(request); } catch (error) { return upstreamFailure(request, error); }
}
