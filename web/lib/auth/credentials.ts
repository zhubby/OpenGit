/**
 * [INPUT]: 账号密码或个人令牌、CSRF 证明和上游身份。
 * [OUTPUT]: 严格字段校验、加密会话与不包含上游令牌的响应。
 * [POS]: 登录、注册和改密共用的 BFF 认证边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { createSession, currentSession, deleteCurrentSession, sessionCookieOptions, SESSION_COOKIE } from "./session";

export async function credentialBody(request: Request, fields: string[]) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  let body: unknown;
  try { body = await readJsonBody(request); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== fields.length || !Object.keys(body).every(key => fields.includes(key)) || !Object.values(body).every(value => typeof value === "string")) {
    return jsonFailure(request, 400, "BAD_REQUEST", "The credential fields are invalid.");
  }
  return body as Record<string, string>;
}

export async function establishSession(request: Request, token: string, status = 200) {
  const client = requestClient(request);
  const requestId = request.headers.get("x-request-id") ?? undefined;
  const profile = await client.profile(token, requestId);
  if (profile.disabled === true || typeof profile.login !== "string" || !profile.login) return jsonFailure(request, 401, "UNAUTHORIZED", "Invalid credentials.");
  await client.listTokens(token, requestId);
  const old = await currentSession();
  if (old) await deleteCurrentSession();
  const session = createSession(profile.login, token, String(profile.display || profile.login), Boolean(profile.admin));
  const response = jsonSuccess(request, { login: session.login, display: session.display, admin: session.admin, expiresAt: new Date(session.expiresAt).toISOString() }, status);
  const csrfName = process.env.NODE_ENV === "production" ? "__Host-opengit_csrf" : "opengit_csrf";
  response.cookies.set(SESSION_COOKIE, session.id, sessionCookieOptions());
  response.cookies.set(csrfName, crypto.randomUUID() + crypto.randomUUID().replaceAll("-", ""), { httpOnly: false, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 3600 });
  return response;
}

export async function passwordSession(request: Request, register: boolean) {
  const body = await credentialBody(request, ["login", "password"]);
  if (body instanceof Response) return body;
  const size = Buffer.byteLength(body.password, "utf8");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.login) || body.login.endsWith(".") || body.login.includes("..") || size < (register ? 8 : 1) || size > 256) return jsonFailure(request, 400, "BAD_REQUEST", "Enter a valid username and a password of up to 256 UTF-8 bytes. New passwords require at least 8 bytes.");
  try {
    const client = requestClient(request);
    const requestId = request.headers.get("x-request-id") ?? undefined;
    const value = await (register ? client.register(body, requestId) : client.passwordLogin(body, requestId));
    if (typeof value.token !== "string" || !value.token) throw new Error("Invalid credential response");
    return await establishSession(request, value.token, register ? 201 : 200);
  } catch (error) { return upstreamFailure(request, error); }
}
