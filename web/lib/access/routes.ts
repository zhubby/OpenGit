/**
 * [INPUT]: 当前请求、严格 JSON 与固定组织或仓库路径。
 * [OUTPUT]: 会话和 CSRF 校验、固定路径参数及脱敏错误。
 * [POS]: 权限管理 BFF 的公共校验，不提供任意 RPC 转发。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { jsonFailure } from "@/lib/api/errors";
import { isSession, pathPart, requireSession } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
import type { Session } from "@/lib/auth/session";
export function noQuery(request: Request) { return new URL(request.url).search !== "" ? jsonFailure(request, 400, "BAD_REQUEST", "Unexpected query parameters.") : null; }
export async function readMutation<T>(request: Request, validate: (value: unknown) => T | null): Promise<{ session: Session; input: T } | Response> {
  const csrf = await csrfFailure(request);
  if (csrf) return csrf;
  const query = noQuery(request);
  if (query) return query;
  if (request.headers.has("idempotency-key")) return jsonFailure(request, 400, "BAD_REQUEST", "Idempotency keys are unsupported for this operation.");
  const session = await requireSession(request);
  if (!isSession(session)) return session;
  try {
    const input = validate(await readJsonBody(request));
    return input === null ? jsonFailure(request, 400, "BAD_REQUEST", "Invalid access management body.") : { session, input };
  } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid JSON body."); }
}
export async function orgPath(params: Promise<{ org: string }>) { const value = (await params).org; return pathPart(value); }
export const requestId = (request: Request) => request.headers.get("x-request-id") ?? undefined;
