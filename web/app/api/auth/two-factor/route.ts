/**
 * [INPUT]: 登录二次挑战、TOTP 或恢复码、保持登录选择与同源 CSRF 证明。
 * [OUTPUT]: 二次认证后的 HttpOnly 会话，沿用密码表单的保持登录选择。
 * [POS]: 会话创建失败沿用统一错误映射。 密码登录第二步 BFF，不向浏览器返回上游令牌。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { credentialBody, establishSession } from "@/lib/auth/credentials";
import { jsonFailure } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const parsed = await credentialBody(request, ["challenge", "code"], true, 2048);
  if (parsed instanceof Response) return parsed;
  const { challenge, code } = parsed.credentials;
  if (!challenge || !code || challenge.length > 256 || code.length > 19) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid two-factor request.");
  }
  try {
    const credential = await requestClient(request).completePasswordLogin({ challenge, code }, request.headers.get("x-request-id") ?? undefined);
    if (typeof credential.token !== "string" || !credential.token) {
      return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit returned an invalid credential.", true);
    }
    return await establishSession(request, credential.token, 200, parsed.remember);
  } catch (error) { return upstreamFailure(request, error); }
}
