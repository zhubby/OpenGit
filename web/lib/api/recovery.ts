/**
 * [INPUT]: 原写入路径、正文、方法与页面内保存的幂等键。
 * [OUTPUT]: 完整请求对应的键、只读回执或当前资源。
 * [POS]: 浏览器的表单、列表与上传恢复共享。断线仅查询，不自动提交。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFailure } from "@/lib/api/browser-write";

export type Attempt = { payload: string; key: string };

export function createAttempt(data: unknown, previous?: Attempt | null): Attempt {
  const payload = JSON.stringify(data);
  return previous?.payload === payload ? previous : { payload, key: crypto.randomUUID() };
}

export async function readResource<T>(path: string, headers?: Record<string, string>): Promise<T> {
  const response = await fetch(path, { cache: "no-store", headers, redirect: "error" });
  if (!response.ok) throw await readFailure(response);
  const data = (await response.json()).data;
  if (!data || typeof data !== "object") throw new Error();
  return data as T;
}

export function receipt(repo: string, method: "create_issue" | "comment" | "create_release", key: string) {
  return readResource<{ number?: string; id?: string; tag?: string }>(`/api/repos/${repo}/receipts`, {
    "idempotency-key": key, "x-operation-method": method,
  });
}
