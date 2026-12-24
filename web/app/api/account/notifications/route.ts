/**
 * [INPUT]: 本人会话及经同源 CSRF 校验的邮件地址和通知开关。
 * [OUTPUT]: 本人邮件通知偏好、验证进度与发信服务可用性。
 * [POS]: 个人通知设置 BFF，不接受指定账号或自报验证状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody, stringField } from "@/lib/api/validation";
import { projectEmailPreferences } from "@/lib/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  try {
    const result = await requestClient(request).getEmailPreferences(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectEmailPreferences(result));
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const body = await objectBody(request, ["email", "enabled"], 1024);
  if (body instanceof Response) return body;
  const { enabled, email } = body;
  if (typeof enabled !== "boolean" || !stringField(email, 254) || /[\r\n]/.test(email) || (enabled && !email.trim())) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid email preferences.");
  }
  try {
    const result = await requestClient(request).updateEmailPreferences(session.token, { enabled, email: email.trim() }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectEmailPreferences(result));
  } catch (error) { return upstreamFailure(request, error); }
}
