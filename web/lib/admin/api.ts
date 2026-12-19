/**
 * [INPUT]: 浏览器请求及当前会话，不透明 Cookie 内的角色仅作历史记录。
 * [OUTPUT]: 逐次重新验证的管理员会话或 401/403/上游故障响应。
 * [POS]: Admin BFF 共享服务端门禁，后续 RPC 使用同一用户令牌继续鉴权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { isSession, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { assertAdministrator } from "./access";

export async function requireAdministrator(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    await assertAdministrator(session, request.headers.get("x-request-id") ?? undefined);
    return session;
  } catch (error) { return upstreamFailure(request, error); }
}
