/**
 * [INPUT]: 固定同源 BFF 路径、创建、修改或删除所需的 JSON 数据与可选幂等键。
 * [OUTPUT]: JSON 数据、204 空响应或可翻译的固定错误类别。
 * [POS]: 客户端表单共享 CSRF 与失败处理，不自动重试写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export class WriteFailure extends Error {
  constructor(readonly kind: "conflict" | "forbidden" | "invalid" | "unavailable") { super(kind); }
}
export async function browserWrite<T>(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", data: unknown, key?: string): Promise<T> {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  const proof = await csrf.json();
  if (!csrf.ok || typeof proof.data?.token !== "string") throw new WriteFailure("unavailable");
  const response = await fetch(path, {
    method, headers: { "content-type": "application/json", "x-csrf-token": proof.data.token, ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw new WriteFailure(response.status === 409 || response.status === 412 ? "conflict" : [401, 403, 404].includes(response.status) ? "forbidden" : [400, 413].includes(response.status) ? "invalid" : "unavailable");
  if (response.status === 204) return undefined as T;
  return (await response.json()).data as T;
}
