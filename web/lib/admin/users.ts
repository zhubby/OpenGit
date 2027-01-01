/**
 * [INPUT]: 已授权的管理员令牌、用户名筛选和非负偏移量。
 * [OUTPUT]: 含账号邮箱的管理员用户摘要，返回真实的下一页偏移或 null。
 * [POS]: 用户管理页面和 BFF 共用 AdminListUsers，普通成员选择器仍使用 ListUsers。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { strictNonNegativeInt, type RpcValue } from "@/lib/api/opengit";
import { openGitClient } from "@/lib/opengit/grpc";

export function userQuery(params: URLSearchParams) {
  if ([...params.keys()].some(key => !["q", "after", "limit"].includes(key) || params.getAll(key).length !== 1)) return null;
  const query = params.get("q") ?? "";
  const after = strictNonNegativeInt(params.get("after") ?? "0");
  const limit = Number(strictNonNegativeInt(params.get("limit") ?? "20"));
  if (after === null || limit < 1 || limit > 200 || Buffer.byteLength(query) > 200 || query.includes("\0")) return null;
  return { query, after, limit };
}

export function projectAdminUser(row: RpcValue) {
  return {
    login: String(row.login ?? ""), display: String(row.display ?? ""), email: String(row.email ?? ""),
    admin: row.admin === true, disabled: row.disabled === true,
    avatarSeed: String(row.avatarSeed ?? row.avatar_seed ?? ""),
  };
}

export type AdminUser = ReturnType<typeof projectAdminUser>;
export type UserQuery = NonNullable<ReturnType<typeof userQuery>>;

export async function loadAdminUsers(token: string, { query, after, limit }: UserQuery, requestId?: string) {
  const client = openGitClient();
  async function read(offset: string, size: number) {
    const result = await client.adminListUsers(token, { after: offset, limit: String(size), query: query.toLowerCase(), deleted: false }, requestId);
    return Array.isArray(result.users) ? result.users : [];
  }
  // AdminListUsers 的单次上限为 200。满额查询仅在列表恰好填满时多读一条。
  const rows = await read(after, Math.min(200, limit + 1));
  const next = String(BigInt(after) + BigInt(limit));
  const more = rows.length > limit || (rows.length === 200 && limit === 200 && (await read(next, 1)).length > 0);
  return { users: rows.slice(0, limit).map(projectAdminUser), nextAfter: more ? next : null };
}
