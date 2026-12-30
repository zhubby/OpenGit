/**
 * [INPUT]: 当前会话和同源 CSRF 证明。
 * [OUTPUT]: 不包含令牌的重新发送状态。
 * [POS]: 登录后账号邮箱验证重发 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const failure = await csrfFailure(request); if (failure) return failure;
  const session = await requireSession(request); if (!isSession(session)) return session;
  try {
    const result = await requestClient(request).requestAccountEmailVerification(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { accepted: Boolean(result.accepted), verified: Boolean(result.verified), expires: String(result.expires ?? "0") });
  } catch (error) { return upstreamFailure(request, error); }
}
