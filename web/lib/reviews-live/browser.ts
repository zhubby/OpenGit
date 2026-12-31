/**
 * [INPUT]: 同源 MR 操作路径、已确认的 JSON 参数和可选幂等键。
 * [OUTPUT]: 只读请求、共用写入接口与保留请求 ID 的领域错误。
 * [POS]: 浏览器 MR 请求边界，不显示上游原始错误。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { asFailure, browserWrite, readFailure } from "@/lib/api/browser-write";

export async function mergeFetch<T>(path: string, method: "GET" | "PATCH" | "POST" | "DELETE" = "GET", data?: unknown, idempotencyKey?: string, signal?: AbortSignal): Promise<T> {
  if (method !== "GET") return browserWrite<T>(path, method, data, idempotencyKey);
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw await readFailure(response);
  return (await response.json()).data as T;
}

export function failureKey(error: unknown) {
  switch (asFailure(error).status) {
    case 409: return "conflict_reload";
    case 412: return "blocked_policy";
    case 403: case 404: return "permission_denied";
    case 401: return "session_ended";
    case 400: case 413: return "invalid_request";
    default: return "request_failed";
  }
}
