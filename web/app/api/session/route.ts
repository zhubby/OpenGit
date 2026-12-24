/**
 * [INPUT]: 不透明 Web 会话 Cookie 与上游实时身份。
 * [OUTPUT]: 有效会话摘要或脱敏错误，仅在已确认身份失效时撤销本地会话。
 * [POS]: Web 会话查询，区分上游故障与撤权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { currentSession, revokeSession } from "@/lib/auth/session";
import { liveProfile } from "@/lib/admin/access";
import { upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  try {
    await liveProfile(session, request.headers.get("x-request-id") ?? undefined);
  } catch (error) {
    const failure = upstreamFailure(request, error);
    if (failure.status === 401) revokeSession(session.id);
    return failure;
  }
  return jsonSuccess(request, {
    login: session.login,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
}
