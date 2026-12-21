/**
 * [INPUT]: 已认证 BFF 请求、仓库和 MR 路径及有界 JSON。
 * [OUTPUT]: 历史 MR 只读门禁、固定 MR 校验、上游类型校验和安全错误。
 * [POS]: MR 路由共用的请求校验，不允许任意 RPC 转发。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { jsonFailure } from "@/lib/api/errors";
import { isSession, positiveInt, repoName, requireSession, requestClient } from "@/lib/api/opengit";
import { csrfFailure, readJsonBody, RequestBodyTooLargeError } from "@/lib/api/security";
export type MergeContext = { params: Promise<{ owner: string; name: string; number: string }> };
export async function mergeRequest(request: Request, context: MergeContext, write = false) {
  if (write) { const denied = await csrfFailure(request); if (denied) return denied; }
  const session = await requireSession(request); if (!isSession(session)) return session;
  const { owner, name, number } = await context.params;
  const repo = repoName(owner, name); const id = positiveInt(number);
  if (!repo || !id || id !== BigInt(id).toString()) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid merge request path.");
  const client = requestClient(request); const requestId = request.headers.get("x-request-id") ?? undefined;
  const key = { repo, number: id }; const item = await client.getItem(session.token, key, requestId);
  if (item.kind !== "mr") return jsonFailure(request, 404, "NOT_FOUND", "Merge request not found.");
  if (write && String(item.author).startsWith("external:")) return jsonFailure(request, 412, "PRECONDITION_FAILED", "Historical merge request.");
  return { session, client, key, item, requestId };
}
export async function bodyObject(request: Request, fields: string[]): Promise<Record<string, unknown> | Response> {
  try {
    const value = await readJsonBody(request);
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) return jsonFailure(request, 400, "BAD_REQUEST", "Invalid request body.");
    return value as Record<string, unknown>;
  } catch (error) { return jsonFailure(request, error instanceof RequestBodyTooLargeError ? 413 : 400, "BAD_REQUEST", "Invalid request body."); }
}
export const oid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
export const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 100 && value.every(item => typeof item === "string" && item.length <= 80);
export function queryFields(request: Request, names: string[]) { const query = new URL(request.url).searchParams; return [...query.keys()].every(key => names.includes(key) && query.getAll(key).length === 1) ? query : null; }
