/**
 * [INPUT]: 同源 MR 操作路径、已确认的 JSON 参数和可选幂等键。
 * [OUTPUT]: 安全 JSON 或固定、可翻译的操作失败类型。
 * [POS]: 浏览器 MR 请求边界，不显示上游原始错误。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export class MergeFailure extends Error { constructor(readonly key: string) { super(key); } }
export async function mergeFetch<T>(path: string, method = "GET", data?: unknown, idempotencyKey?: string, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    const response = await fetch("/api/auth/csrf", { cache: "no-store" });
    const csrf = await response.json();
    if (!response.ok || typeof csrf.data?.token !== "string") throw new MergeFailure("request_failed");
    headers["x-csrf-token"] = csrf.data.token;
    headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  }
  const response = await fetch(path, { method, headers, ...(data !== undefined ? { body: JSON.stringify(data) } : {}), cache: "no-store", signal });
  const body = await response.json();
  if (!response.ok) throw new MergeFailure(response.status === 409 ? "conflict_reload" : response.status === 412 ? "blocked_policy" : response.status === 403 || response.status === 404 ? "permission_denied" : response.status === 401 ? "session_ended" : response.status === 400 || response.status === 413 ? "invalid_request" : "request_failed");
  return body.data as T;
}
export const failureKey = (error: unknown) => error instanceof MergeFailure ? error.key : "request_failed";
