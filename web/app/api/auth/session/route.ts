/**
 * [INPUT]: 完整个人令牌和 CSRF 证明。
 * [OUTPUT]: 兼容既有 Token 登录的服务端加密会话。
 * [POS]: 显式 BFF 认证入口，浏览器不接收上游令牌。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure } from "@/lib/api/errors";
import { upstreamFailure } from "@/lib/api/opengit";
import { credentialBody, establishSession } from "@/lib/auth/credentials";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const body = await credentialBody(request, ["token"]);
  if (body instanceof Response) return body;
  if (!body.token || body.token.length > 4096) return jsonFailure(request, 400, "BAD_REQUEST", "A personal token is required.");
  try { return await establishSession(request, body.token); }
  catch (error) { return upstreamFailure(request, error); }
}
