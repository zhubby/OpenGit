/**
 * [INPUT]: 本人会话、同源 CSRF 证明与邮箱验证码。
 * [OUTPUT]: 个人通知偏好及验证状态，不返回验证码或上游错误正文。
 * [POS]: 本人待验证邮箱的确认入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";
import { projectEmailPreferences } from "@/lib/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const body = await objectBody(request, ["code"], 256);
  if (body instanceof Response) return body;
  if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
    return jsonFailure(request, 400, "BAD_REQUEST", "Invalid verification code.");
  }
  try {
    const result = await requestClient(request).verifyEmail(session.token, { code: body.code }, request.headers.get("x-request-id") ?? undefined);
    // 上游提交失败次数后返回未验证状态。浏览器收到明确失败，不能把它当成验证成功。
    const preferences = projectEmailPreferences(result);
    if (!preferences.verified) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid or expired verification code.");
    return jsonSuccess(request, preferences);
  } catch (error) { return upstreamFailure(request, error); }
}
