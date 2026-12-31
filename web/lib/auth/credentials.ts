/**
 * [INPUT]: 注册用户名和邮箱、登录标识及密码、二次挑战或个人令牌、可选保持登录标记、CSRF 证明和上游身份。
 * [OUTPUT]: 严格字段校验、加密会话与不包含上游令牌的响应。
 * [POS]: 登录、注册和改密共用的 BFF 认证边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import { pathPart, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { accountEmail } from "@/lib/account/email";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";
import * as grpc from "@grpc/grpc-js";
import { createSession, currentSession, revokeSession, secureCookies, sessionCookieOptions, SESSION_COOKIE } from "./session";

export async function credentialBody(request: Request, fields: string[], allowRemember = false, maxBytes?: number) {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  let body: unknown;
  try { body = await readJsonBody(request, maxBytes); }
  catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "A valid bounded JSON body is required."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "The credential fields are invalid.");
  }
  const { remember = true, ...credentials } = body as Record<string, unknown>;
  if ((!allowRemember && "remember" in body) || typeof remember !== "boolean" ||
      Object.keys(credentials).length !== fields.length || !fields.every(key => typeof credentials[key] === "string")) {
    return jsonFailure(request, 400, "BAD_REQUEST", "The credential fields are invalid.");
  }
  return { credentials: credentials as Record<string, string>, remember };
}

export async function establishSession(request: Request, token: string, status = 200, remember = true) {
  const client = requestClient(request);
  const requestId = request.headers.get("x-request-id") ?? undefined;
  const profile = await client.profile(token, requestId);
  if (profile.disabled === true || typeof profile.login !== "string" || !profile.login) return jsonFailure(request, 401, "UNAUTHORIZED", "Invalid credentials.");
  await client.listTokens(token, requestId);
  const old = await currentSession();
  if (old) revokeSession(old.id);
  const session = createSession(profile.login, token, String(profile.display || profile.login), Boolean(profile.admin));
  const response = jsonSuccess(request, { login: session.login, display: session.display, admin: session.admin, expiresAt: new Date(session.expiresAt).toISOString() }, status);
  const csrfName = secureCookies() ? "__Host-opengit_csrf" : "opengit_csrf";
  response.cookies.set(SESSION_COOKIE, session.id, sessionCookieOptions(remember));
  response.cookies.set(csrfName, crypto.randomUUID() + crypto.randomUUID().replaceAll("-", ""), { httpOnly: false, secure: secureCookies(), sameSite: "lax", path: "/", maxAge: 3600 });
  return response;
}

export async function passwordSession(request: Request, register: boolean) {
  const parsed = await credentialBody(request, register ? ["login", "email", "password"] : ["login", "password"], !register);
  if (parsed instanceof Response) return parsed;
  const { credentials: body, remember } = parsed;
  const size = Buffer.byteLength(body.password, "utf8");
  const login = !register && body.login.includes("@") ? accountEmail(body.login, "login") : pathPart(body.login);
  const email = register ? accountEmail(body.email) : null;
  if (!login || (register && !email) || size < (register ? 8 : 1) || size > 256) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid username, email or password format.");
  }
  try {
    const client = requestClient(request);
    const requestId = request.headers.get("x-request-id") ?? undefined;
    const credentials = { login, password: body.password };
    let value: Record<string, unknown>;
    if (register) {
      try {
        value = await client.register({ ...credentials, email }, requestId);
      } catch (error) {
        if (!(error instanceof OpenGitGrpcError) || error.code !== grpc.status.FAILED_PRECONDITION) throw error;
        const pending = await client.registerWithEmailVerification({ ...credentials, email }, requestId);
        const pendingCredential = pending.credential && typeof pending.credential === "object" ? pending.credential as Record<string, unknown> : undefined;
        if (typeof pendingCredential?.token === "string" && pendingCredential.token) {
          value = pendingCredential;
        } else {
          return jsonSuccess(request, {
            accepted: true,
            requiresEmailVerification: true,
            login: String(pending.login ?? login),
            expires: String(pending.expires ?? "0"),
          }, 202);
        }
      }
    } else {
      const pending = await client.beginPasswordLogin(credentials, requestId);
      const pendingCredential = pending.credential && typeof pending.credential === "object" ? pending.credential as Record<string, unknown> : undefined;
      if (pending.requiresTwoFactor === true && typeof pending.challenge === "string" && pending.challenge) {
        return jsonSuccess(request, { requiresTwoFactor: true, challenge: pending.challenge, expires: String(pending.expires ?? "0") }, 202);
      }
      if (!pendingCredential || typeof pendingCredential.token !== "string") throw new Error("Invalid credential response");
      value = pendingCredential;
    }
    if (typeof value.token !== "string" || !value.token) throw new Error("Invalid credential response");
    return await establishSession(request, value.token, register ? 201 : 200, remember);
  } catch (error) { return upstreamFailure(request, error); }
}
