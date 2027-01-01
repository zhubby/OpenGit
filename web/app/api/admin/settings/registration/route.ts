/**
 * [INPUT]: 实时管理员身份、同源 CSRF 证明和完整带版本的注册策略。
 * [OUTPUT]: 当前或更新后的注册策略，版本冲突时返回 409。
 * [POS]: 系统配置中的注册策略 BFF，读写均独立复核实例管理员权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { requireAdministrator } from "@/lib/admin/api";
import { parseRegistrationPolicy, projectRegistrationPolicy } from "@/lib/admin/registration";
import { jsonFailure, jsonSuccess } from "@/lib/api/errors";
import { isSession, requestClient, upstreamFailure } from "@/lib/api/opengit";
import { csrfFailure } from "@/lib/api/security";
import { objectBody } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  try {
    const result = await requestClient(request).getRegistrationPolicy(session.token, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectRegistrationPolicy(result));
  } catch (error) { return upstreamFailure(request, error); }
}

export async function PATCH(request: Request) {
  const session = await requireAdministrator(request);
  if (!isSession(session)) return session;
  const failure = await csrfFailure(request);
  if (failure) return failure;
  if (new URL(request.url).search) return jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.");
  const body = await objectBody(request, ["mode", "requireEmailVerify", "version"]);
  if (body instanceof Response) return body;
  const policy = parseRegistrationPolicy(body);
  if (!policy) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid registration policy.");
  try {
    const result = await requestClient(request).updateRegistrationPolicy(session.token, policy, request.headers.get("x-request-id") ?? undefined);
    return jsonSuccess(request, projectRegistrationPolicy(result));
  } catch (error) { return upstreamFailure(request, error); }
}
