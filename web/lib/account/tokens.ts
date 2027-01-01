/**
 * [INPUT]: 令牌创建请求和 OpenGit 返回的本人令牌列表。
 * [OUTPUT]: 严格的创建规格与不含令牌明文的列表摘要。
 * [POS]: 个人设置页面、弹窗和令牌 BFF 的共享契约。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export type TokenSpec = {
  repo: string;
  role: string;
  ttl: string;
  service: boolean;
  name: string;
  scopes: string[];
};
export type TokenSummary = Omit<TokenSpec, "ttl"> & { id: string; expires: string; lastUsed: string };
export type CreatedToken = { id: string; token: string; expires: string; service: boolean };

export const tokenNameLimit = 120;
const fields: (keyof TokenSpec)[] = ["repo", "role", "ttl", "service", "name", "scopes"];

export function isTokenSpec(value: unknown): value is TokenSpec {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  return Object.keys(body).every(key => fields.some(field => field === key))
    && typeof body.repo === "string" && typeof body.role === "string" && /^[1-5]$/.test(body.role)
    && typeof body.ttl === "string" && /^(?:0|[1-9]\d{0,18})$/.test(body.ttl)
    && typeof body.service === "boolean" && typeof body.name === "string" && body.name.length <= tokenNameLimit
    && Array.isArray(body.scopes) && body.scopes.every(scope => typeof scope === "string" && scope.length <= 80);
}

export function tokenSummaries(tokens: unknown): TokenSummary[] {
  if (!Array.isArray(tokens)) throw new Error("Invalid token list.");
  return tokens.map(row => ({
    id: String(row.id ?? ""), name: String(row.name ?? ""), repo: String(row.repo ?? ""),
    role: String(row.role ?? "0"), service: row.service === true, expires: String(row.expires ?? "0"),
    lastUsed: String(row.lastUsed ?? row.last_used ?? "0"), scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
  }));
}
