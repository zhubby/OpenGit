/**
 * [INPUT]: 已授权的管理员令牌、用户名筛选和非负偏移量。
 * [OUTPUT]: 仅公开用户摘要，返回真实的下一页偏移或 null。
 * [POS]: 用户管理页面和 BFF 共用 ListUsers 适配，保留其他成员选择器的协议。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { strictNonNegativeInt, type RpcValue } from "@/lib/api/opengit";
import { openGitClient } from "@/lib/opengit/grpc";

export function userQuery(params: URLSearchParams) {
  if ([...params.keys()].some(key => !["q", "after", "limit"].includes(key) || params.getAll(key).length !== 1)) return null;
  const query = params.get("q") ?? "";
  const after = strictNonNegativeInt(params.get("after") ?? "0");
  const limit = Number(strictNonNegativeInt(params.get("limit") ?? "20"));
  if (after === null || limit < 1 || limit > 200 || query.length > 200 || query.includes("\0")) return null;
  return { query, after, limit };
}

export function projectAdminUser(row: RpcValue) {
  return {
    login: String(row.login ?? ""), display: String(row.display ?? ""),
    admin: row.admin === true, disabled: row.disabled === true,
    avatarSeed: String(row.avatarSeed ?? row.avatar_seed ?? ""),
  };
}

export type AdminUser = ReturnType<typeof projectAdminUser>;
export type UserQuery = NonNullable<ReturnType<typeof userQuery>>;

export async function loadAdminUsers(token: string, { query, after, limit }: UserQuery, requestId?: string) {
  const client = openGitClient();
  async function read(offset: string, size: number) {
    const result = await client.listUsers(token, { after: offset, limit: String(size), query: query.toLowerCase(), deleted: false }, requestId);
    return Array.isArray(result.users) ? result.users : [];
  }
  // ListUsers 的单次上限为 200。满额查询仅在列表恰好填满时多读一条。
  const rows = await read(after, Math.min(200, limit + 1));
  const next = String(BigInt(after) + BigInt(limit));
  const more = rows.length > limit || (rows.length === 200 && limit === 200 && (await read(next, 1)).length > 0);
  return { users: rows.slice(0, limit).map(projectAdminUser), nextAfter: more ? next : null };
}
