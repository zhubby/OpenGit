/**
 * [INPUT]: 仓库、分支、未编码的路径及完整提交 SHA。
 * [OUTPUT]: 保留分支和路径的历史与提交短链接，以及 SHA 格式校验。
 * [POS]: 仓库代码页、历史分页、提交详情和 BFF 共用的纯函数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { repositoryHref } from "@/lib/resource-routes";
export function isCommitOid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

function url(owner: string, repo: string, route: string, ref: string, path: string, extra: Record<string, string>) {
  const query = new URLSearchParams({ ref, ...(path ? { path } : {}), ...extra });
  return `${repositoryHref(owner, repo)}/${route}?${query}`;
}

export function historyHref(owner: string, repo: string, ref: string, path = "", page = 1) {
  return url(owner, repo, "commits", ref, path, page > 1 ? { page: String(page) } : {});
}

export function commitHref(owner: string, repo: string, oid: string, ref: string, path = "", parent = "") {
  return url(owner, repo, `commit/${encodeURIComponent(oid)}`, ref, path, parent ? { parent } : {});
}
