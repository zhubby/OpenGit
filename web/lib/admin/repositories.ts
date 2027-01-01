/**
 * [INPUT]: 管理员仓库筛选、翻页游标、令牌和管理专用 RPC 响应。
 * [OUTPUT]: 限定的仓库摘要及下一页游标，保留十进制版本和删除时间。
 * [POS]: 页面与 BFF 共享。普通仓库读取权限仅决定是否显示仓库链接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { pathPart, strictNonNegativeInt, type RpcValue } from "@/lib/api/opengit";
import { openGitClient } from "@/lib/opengit/grpc";

export function repositoryQuery(params: URLSearchParams) {
  if ([...params.keys()].some(k => !["q", "owner", "state", "after", "limit"].includes(k) || params.getAll(k).length !== 1)) return null;
  const query = (params.get("q") ?? "").trim();
  const owner = (params.get("owner") ?? "").trim();
  const state = params.get("state") ?? "";
  const after = strictNonNegativeInt(params.get("after") ?? "0");
  const limit = Number(strictNonNegativeInt(params.get("limit") ?? "20"));
  if (Buffer.byteLength(query) > 200 || query.includes("\0") || (owner && !pathPart(owner)) ||
      !["", "active", "archived", "deleted"].includes(state) || after === null || limit < 1 || limit > 200) return null;
  return { query, owner, state, after, limit };
}

export function projectAdminRepository(row: RpcValue) {
  return {
    id: String(row.id), owner: String(row.owner), name: String(row.name), description: String(row.description ?? ""),
    branch: String(row.branch), public: row.public === true, archived: row.archived === true,
    version: String(row.version), deleted: String(row.deleted ?? "0"), canRead: row.canRead === true,
  };
}

export type AdminRepository = ReturnType<typeof projectAdminRepository>;
export type RepositoryQuery = NonNullable<ReturnType<typeof repositoryQuery>>;

export async function loadAdminRepositories(token: string, input: RepositoryQuery, requestId?: string) {
  const page = await openGitClient().adminListRepositories(token, input, requestId);
  const rows = page.repositories;
  const next = strictNonNegativeInt(String(page.nextAfter ?? "0"));
  if (!Array.isArray(rows) || rows.length > input.limit || next === null || (next !== "0" && BigInt(next) <= BigInt(input.after))) {
    throw new Error("Invalid Admin repository page.");
  }
  return { repositories: rows.map(projectAdminRepository), nextAfter: next === "0" ? null : next };
}
