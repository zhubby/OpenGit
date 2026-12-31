/**
 * [INPUT]: 仅接受一次性邮箱验证令牌和同源 CSRF 证明。
 * [OUTPUT]: 验证成功后的 HttpOnly 会话，令牌不回显。
 * [POS]: 会话创建失败沿用统一错误映射。 注册邮箱验证 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { credentialBody, establishSession } from "@/lib/auth/credentials";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const parsed = await credentialBody(request, ["token"], false, 1024);
  if (parsed instanceof Response) return parsed;
  const { token } = parsed.credentials;
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid verification token.");
  try {
    const result = await requestClient(request).verifyAccountEmail({ token }, request.headers.get("x-request-id") ?? undefined);
    const credential = result.credential && typeof result.credential === "object" ? result.credential as Record<string, unknown> : undefined;
    if (typeof credential?.token === "string" && credential.token) return await establishSession(request, credential.token, 200, true);
    return jsonSuccess(request, { verified: true });
  } catch (error) { return upstreamFailure(request, error); }
}
