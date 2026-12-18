/**
 * [INPUT]: Full personal token and CSRF proof.
 * [OUTPUT]: Opaque server session after Profile and ListTokens succeed.
 * [POS]: Explicit authentication boundary.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { createSession, currentSession, sessionCookieOptions, SESSION_COOKIE } from "@/lib/auth/session";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const csrf = await csrfFailure(request); if (csrf) return csrf;
  let body: unknown;
  try { body = await readJsonBody(request); }
  catch (error) { if (error instanceof RequestBodyTooLargeError) return jsonFailure(request, 413, "BAD_REQUEST", error.message); return jsonFailure(request, 400, "BAD_REQUEST", "The request body must be JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).every((key) => key === "token")) return jsonFailure(request, 400, "BAD_REQUEST", "Only token is accepted.");
  const token = "token" in body && typeof body.token === "string" ? body.token : "";
  if (!token || token.length > 4096) return jsonFailure(request, 400, "BAD_REQUEST", "A personal token is required.");
  try {
    const client = requestClient(request); const requestId = request.headers.get("x-request-id") ?? undefined;
    const profile = await client.profile(token, requestId);
    if (profile.disabled === true || typeof profile.login !== "string" || !profile.login) return jsonFailure(request, 401, "UNAUTHORIZED", "Invalid credentials.");
    await client.listTokens(token, requestId);
    const old = await currentSession(); if (old) await (await import("@/lib/auth/session")).deleteCurrentSession();
    const session = createSession(String(profile.login ?? ""), token, String(profile.display ?? profile.login ?? ""), Boolean(profile.admin));
    const response = jsonSuccess(request, { login: session.login, display: session.display, admin: session.admin, expiresAt: new Date(session.expiresAt).toISOString() });
    const csrfName = process.env.NODE_ENV === "production" ? "__Host-opengit_csrf" : "opengit_csrf";
    response.cookies.set(SESSION_COOKIE, session.id, sessionCookieOptions()); response.cookies.set(csrfName, crypto.randomUUID() + crypto.randomUUID().replaceAll("-", ""), { httpOnly: false, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 3600 });
    return response;
  } catch (error) {
    if (error instanceof Error && "code" in error && Number((error as { code: unknown }).code) === 16) return jsonFailure(request, 401, "UNAUTHORIZED", "Invalid credentials.");
    return upstreamFailure(request, error);
  }
}
