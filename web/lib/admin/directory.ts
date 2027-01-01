/**
 * [INPUT]: 组织、仓库和项目管理的 GET 参数、上游名称或 int64 游标。
 * [OUTPUT]: 已校验的查询条件、保留筛选的翻页地址及演示分页与组织摘要。
 * [POS]: 服务端页面共享。只把当前游标交给上游，回退记录不参与权限判断。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import type { Organization } from "@/lib/directory";
import { notFound } from "next/navigation";
import { pathPart } from "@/lib/resource-routes";
import { strictNonNegativeInt } from "@/lib/api/opengit";

export type DirectoryParams = Record<string, string | string[] | undefined>;
export const directoryPageSize = 20;

export function directoryQuery(kind: "organizations" | "projects" | "repositories", params: DirectoryParams) {
  function read(key: string) {
    const value = params[key] ?? "";
    if (typeof value !== "string") notFound();
    return value;
  }
  function cursor(value: string) {
    if (!value) return "";
    if (kind === "organizations") return pathPart(value) ?? notFound();
    return strictNonNegativeInt(value) ?? notFound();
  }
  const query = read("q").trim();
  const owner = kind !== "organizations" ? read("owner").trim() : "";
  const state = kind === "repositories" ? read("state") : "";
  if (!["", "active", "archived", "deleted"].includes(state)) notFound();
  const closed = kind === "projects" ? read("closed") : "";
  if (closed && closed !== "0" && closed !== "1") notFound();
  const includeClosed = closed === "1";
  const limit = Number(strictNonNegativeInt(read("limit") || String(directoryPageSize)));
  if (Buffer.byteLength(query) > 200 || query.includes("\0") || (owner && !pathPart(owner))
    || !Number.isInteger(limit) || limit < 1 || limit > 200) notFound();

  const after = cursor(read("after"));
  const history = after ? read("prev").split(",").filter(Boolean).slice(-32).map(cursor) : [];
  const number = Number(read("page"));
  const page = !after ? 1 : Number.isSafeInteger(number) && number > 1 ? number : null;

  function href(start = "", previous: string[] = [], current: number | null = null) {
    const search = new URLSearchParams();
    if (query) search.set("q", query);
    if (owner) search.set("owner", owner);
    if (state) search.set("state", state);
    if (includeClosed) search.set("closed", "1");
    if (limit !== directoryPageSize) search.set("limit", String(limit));
    if (start) search.set("after", start);
    if (current && current > 1) search.set("page", String(current));
    // 只携带最近的游标，避免大型目录的 URL 随浏览页数无限增长。
    if (previous.length) search.set("prev", previous.slice(-32).join(","));
    return `/admin/${kind}${search.size ? "?" + search : ""}`;
  }

  function pagination(next: string | null) {
    const firstHref = href();
    const previous = history.at(-1);
    return {
      firstHref,
      page,
      previousHref: page === 2 ? firstHref : previous ? href(previous, history.slice(0, -1), page && page - 1) : null,
      nextHref: next ? href(next, after ? [...history, after] : [], page && page + 1) : null,
    };
  }
  return { state, input: { query, owner, includeClosed, after: after || undefined, limit }, pagination };
}

export function fixturePage<T>(rows: T[], limit: number, cursor: (row: T) => string) {
  const items = rows.slice(0, limit);
  return { items, nextAfter: rows.length > limit ? cursor(items[limit - 1]) : null };
}

export function fixtureOrganization(org: Organization) {
  return {
    name: org.name, description: org.description, avatarSeed: org.avatarSeed ?? "", owner: "alice",
    members: String(org.memberCount), repositories: String(org.repositoryCount), projects: "1",
  };
}
