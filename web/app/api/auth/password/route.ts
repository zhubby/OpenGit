/**
 * [INPUT]: 当前会话、当前密码、新密码及 CSRF 证明。
 * [OUTPUT]: 本人改密，撤销其他上游令牌，当前会话继续使用。
 * [POS]: 显式改密 BFF，错误与密码内容隔离。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure, noContent } from "@/lib/api/errors";
import { requestClient, upstreamFailure } from "@/lib/api/opengit";
import { currentSession } from "@/lib/auth/session";
import { credentialBody } from "@/lib/auth/credentials";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const body = await credentialBody(request, ["currentPassword", "password"]);
  if (body instanceof Response) return body;
  const session = await currentSession();
  if (!session) return jsonFailure(request, 401, "UNAUTHORIZED", "A valid session is required.");
  if (!body.currentPassword || Buffer.byteLength(body.currentPassword) > 256 || Buffer.byteLength(body.password) < 8 || Buffer.byteLength(body.password) > 256) return jsonFailure(request, 400, "BAD_REQUEST", "New passwords require 8 to 256 UTF-8 bytes.");
  try {
    await requestClient(request).changePassword(session.token, body, request.headers.get("x-request-id") ?? undefined);
    return noContent(request);
  } catch (error) { return upstreamFailure(request, error); }
}
