/**
 * [INPUT]: 密码找回令牌、新密码和同源 CSRF 证明。
 * [OUTPUT]: 密码更新结果并撤销当前账号的 Web 会话。
 * [POS]: 密码找回完成 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { revokeLoginSessions } from "@/lib/auth/session";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const failure = await csrfFailure(request); if (failure) return failure;
  let body: unknown; try { body = await readJsonBody(request, 2048); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid reset request."); }
  const value = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (typeof value.token !== "string" || typeof value.password !== "string" || !value.token || !value.password) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid reset request.");
  try {
    const result = await requestClient(request).completePasswordReset({ token: value.token, password: value.password }, request.headers.get("x-request-id") ?? undefined);
    if (typeof result.login === "string" && result.login) revokeLoginSessions(result.login);
    return jsonSuccess(request, { reset: true });
  } catch (error) { return upstreamFailure(request, error); }
}
