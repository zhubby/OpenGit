/**
 * [INPUT]: 一次性邮箱验证令牌和同源 CSRF 证明。
 * [OUTPUT]: 验证成功后的 HttpOnly 会话，令牌不回显。
 * [POS]: 注册邮箱验证 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { establishSession } from "@/lib/auth/credentials";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const failure = await csrfFailure(request);
  if (failure) return failure;
  let body: unknown;
  try { body = await readJsonBody(request, 1024); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid verification request."); }
  const token = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).token : undefined;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid verification token.");
  try {
    const result = await requestClient(request).verifyAccountEmail({ token }, request.headers.get("x-request-id") ?? undefined);
    const credential = result.credential && typeof result.credential === "object" ? result.credential as Record<string, unknown> : undefined;
    if (typeof credential?.token === "string" && credential.token) return establishSession(request, credential.token, 200, true);
    return jsonSuccess(request, { verified: true });
  } catch (error) { return upstreamFailure(request, error); }
}
