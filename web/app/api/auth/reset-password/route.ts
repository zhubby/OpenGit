/**
 * [INPUT]: 仅接受密码找回令牌、新密码和同源 CSRF 证明。
 * [OUTPUT]: 密码更新结果并撤销当前账号的 Web 会话。
 * [POS]: 密码找回完成 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { revokeLoginSessions } from "@/lib/auth/session";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { credentialBody } from "@/lib/auth/credentials";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const parsed = await credentialBody(request, ["token", "password"], false, 2048);
  if (parsed instanceof Response) return parsed;
  const { token, password } = parsed.credentials;
  if (!token || !password) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid reset request.");
  try {
    const result = await requestClient(request).completePasswordReset({ token, password }, request.headers.get("x-request-id") ?? undefined);
    if (typeof result.login === "string" && result.login) revokeLoginSessions(result.login);
    return jsonSuccess(request, { reset: true });
  } catch (error) { return upstreamFailure(request, error); }
}
