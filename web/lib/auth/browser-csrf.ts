/**
 * [INPUT]: 浏览器同源会话。
 * [OUTPUT]: 当前请求可用的 CSRF 令牌。
 * [POS]: 客户端写操作共用的 CSRF 预检边界。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
export async function csrfToken(): Promise<string> {
  const response = await fetch("/api/auth/csrf", { cache: "no-store" });
  const payload = await response.json().catch(() => null) as { data?: { token?: string } } | null;
  if (!response.ok || !payload?.data?.token) throw new Error("csrf");
  return payload.data.token;
}
