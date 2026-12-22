/**
 * [INPUT]: 本人 SSH 密钥请求及同源 CSRF 凭证。
 * [OUTPUT]: 仅远端模式可用的已登录会话，拒绝查询参数和幂等键。
 * [POS]: 集合与单条路由共用的请求门禁，OpenGit 逐次复核本人权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure } from "@/lib/api/errors";
import { requireSession } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";

export async function sshKeySession(request: Request) {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") return jsonFailure(request, 404, "NOT_FOUND", "Unavailable.");
  if (request.method !== "GET" && request.method !== "HEAD") {
    const failure = await csrfFailure(request);
    if (failure) return failure;
  }
  if (new URL(request.url).search || request.headers.has("idempotency-key")) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected SSH key options.");
  }
  return requireSession(request);
}
