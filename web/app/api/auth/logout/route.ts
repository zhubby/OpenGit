/**
 * [INPUT]: 当前会话和带 CSRF 证明的退出请求。
 * [OUTPUT]: 撤销当前会话，清理登录与 CSRF Cookie 后返回 204。
 * [POS]: Web 单设备退出入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { csrfFailure } from "@/lib/api/security";
import { clearSessionCookies, currentSession, revokeSession } from "@/lib/auth/session";
import { jsonFailure, noContent } from "@/lib/api/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const failure = await csrfFailure(request);
  if (failure) return failure;
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  revokeSession(session.id);
  await clearSessionCookies();
  return noContent(request);
}
