/**
 * [INPUT]: 本人登录会话、账号邮箱及同源写入的 CSRF 证明。
 * [OUTPUT]: 当前账号的登录及 Git 作者匹配邮箱和占位标记。
 * [POS]: 私有账号邮箱 BFF，独立于通知设置与公开资料。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { accountEmail, projectAccountEmail } from "@/lib/account/email";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, requireSession, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  try {
    const value = await requestClient(request).getAccountEmail(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectAccountEmail(value));
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request) {
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const body = await objectBody(request, ["email"], 1024);
  if (body instanceof Response) return body;
  const email = accountEmail(body.email);
  if (!email) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid account email.");
  try {
    const value = await requestClient(request).updateAccountEmail(session.token, { email }, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectAccountEmail(value));
  } catch (error) { return upstreamFailure(request, error); }
}
