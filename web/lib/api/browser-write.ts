/**
 * [INPUT]: 固定同源 BFF 路径、创建、修改或删除所需的 JSON 数据与可选幂等键。
 * [OUTPUT]: JSON 数据、204 空响应或可翻译的固定错误类别与校验错误码。
 * [POS]: 客户端表单共享 CSRF 与失败处理，不自动重试写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export class WriteFailure extends Error {
  constructor(readonly kind: "conflict" | "forbidden" | "invalid" | "unavailable", readonly code?: string) { super(kind); }
}
export async function browserWrite<T>(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", data: unknown, key?: string): Promise<T> {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  const proof = await csrf.json();
  if (!csrf.ok || typeof proof.data?.token !== "string") throw new WriteFailure("unavailable");
  const response = await fetch(path, {
    method, headers: { "content-type": "application/json", "x-csrf-token": proof.data.token, ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const kind = [409, 412].includes(response.status) ? "conflict" : [401, 403, 404].includes(response.status) ? "forbidden"
      : [400, 413].includes(response.status) ? "invalid" : "unavailable";
    const body = response.status === 400 ? await response.json().catch(() => null) : null;
    throw new WriteFailure(kind, typeof body?.error?.code === "string" ? body.error.code : undefined);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()).data as T;
}
