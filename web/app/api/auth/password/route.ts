/**
 * [INPUT]: 当前会话、当前密码、新密码及 CSRF 证明。
 * [OUTPUT]: 本人改密成功后撤销该账号全部 Web 会话并清理当前 Cookie。
 * [POS]: 显式改密 BFF，错误与密码内容隔离。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, noContent } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { clearSessionCookies, currentSession, revokeLoginSessions } from "@/lib/auth/session";
import { credentialBody } from "@/lib/auth/credentials";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const parsed = await credentialBody(request, ["currentPassword", "password"]);
  if (parsed instanceof Response) return parsed;
  const body = parsed.credentials;
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  if (!body.currentPassword || Buffer.byteLength(body.currentPassword) > 256 || Buffer.byteLength(body.password) < 8 || Buffer.byteLength(body.password) > 256) return jsonFailure(request, 400, "BAD_REQUEST", "New passwords require 8 to 256 UTF-8 bytes.");
  try {
    await requestClient(request).changePassword(session.token, body, request.headers.get("x-request-id") ?? undefined);
  } catch (error) { return upstreamFailure(request, error); }
  revokeLoginSessions(session.login);
  await clearSessionCookies();
  return noContent(request);
}
