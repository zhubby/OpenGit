/**
 * [INPUT]: 登录二次挑战与 TOTP/恢复码，同源 CSRF 证明。
 * [OUTPUT]: 二次认证后的 HttpOnly 会话。
 * [POS]: 1.15 密码登录第二步 BFF。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { establishSession } from "@/lib/auth/credentials";
import { jsonFailure } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody } from "@/lib/api/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const failure = await csrfFailure(request); if (failure) return failure;
  let body: unknown; try { body = await readJsonBody(request, 2048); } catch { return jsonFailure(request, 400, "BAD_REQUEST", "Invalid two-factor request."); }
  const value = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (typeof value.challenge !== "string" || typeof value.code !== "string" || !value.challenge || !value.code) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid two-factor request.");
  try { const credential = await requestClient(request).completePasswordLogin({ challenge: value.challenge, code: value.code }, request.headers.get("x-request-id") ?? undefined); const token = credential.token; if (typeof token !== "string" || !token) return jsonFailure(request, 502, "UPSTREAM_UNAVAILABLE", "OpenGit returned an invalid credential.", true); return establishSession(request, token); } catch (error) { return upstreamFailure(request, error); }
}
