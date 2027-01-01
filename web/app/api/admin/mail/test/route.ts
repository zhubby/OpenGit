/**
 * [INPUT]: 实时管理员会话、同源 CSRF 证明和单个测试邮件收件地址。
 * [OUTPUT]: SMTP 接受后返回发送确认，失败时仅返回统一错误投影。
 * [POS]: 系统邮箱测试 BFF，发信配置、凭据和固定邮件内容均由 Core 管理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody, stringField } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search || request.headers.has("idempotency-key")) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected parameters for test email.");
  }
  const body = await objectBody(request, ["recipient"], 1024);
  if (body instanceof Response) return body;
  const { recipient } = body;
  if (!stringField(recipient, 254) || !recipient.trim() || /\p{Cc}/u.test(recipient)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid recipient address.");
  }
  try {
    await requestClient(request).sendTestEmail(session.token, recipient.trim(), request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, { sent: true });
  } catch (error) { return upstreamFailure(request, error); }
}
