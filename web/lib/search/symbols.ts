/**
 * [INPUT]: 符号查询条件、样例代码树或 SearchSymbols 协议结果。
 * [OUTPUT]: 按名称和精确筛选项匹配的样例声明，或指向已授权提交的源码行链接。
 * [POS]: 仅服务端使用的符号搜索投影，真实搜索与权限检查交给 OpenGit。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from "node:crypto";
import { repos } from "@/lib/fixtures";
import { isCommitOid } from "@/lib/commit-links";
import { findTreeNode, getRepoTree, getTreeRoot, isSafeTreePath, treeHref } from "@/lib/tree";

export type SearchSymbol = {
  repo: string; path: string; name: string; kind: string; language: string;
  line: string; signature: string; oid: string; href: string;
};

type SymbolFilters = {
  repos: string[]; query: string; name: string; kind: string; language: string; path: string; revision: string;
};

// 只复用上游提供的提交号。仓库、路径和行号逐段编码，始终在当前站点打开。
export function projectSymbol(value: unknown): SearchSymbol {
  const item = value as Record<string, string>;
  const [owner, repo, ...extra] = item.repo.split("/");
  const path = item.path.split("/");
  const ref = new URL(item.url, "https://opengit.invalid").searchParams.get("ref");
  const line = String(item.line);
  if (!isCommitOid(ref) || !owner || !repo || extra.length || !isSafeTreePath([owner, repo, ...path]) || !/^[1-9]\d*$/.test(line)) {
    throw new Error("Invalid symbol location");
  }
  return {
    repo: item.repo, path: item.path, name: item.name, kind: item.kind, language: item.language,
    line, signature: item.signature, oid: item.oid, href: `${treeHref(owner, repo, path, ref)}#L${line}`,
  };
}

// 保持声明和样例代码树同步，避免在 BFF 中维护第二份语言解析器。
const declarations = [
  { repo: "alice/demo", path: "crates/core/src/activity.rs", name: "open_repo_stream", language: "rust", kind: "function", line: "2" },
  { repo: "alice/terminal-ui", path: "src/components/terminal.tsx", name: "Terminal", language: "typescript", kind: "function", line: "1" },
];

export function fixtureSymbols(filters: SymbolFilters, cursor: string, limit: number) {
  const fingerprint = createHash("sha256").update(JSON.stringify(filters)).digest("hex");
  const offset = cursor ? Number(cursor.split(".").at(-1)) : 0;
  if (cursor && (!Number.isSafeInteger(offset) || offset < 1 || cursor !== `s1.${fingerprint}.${offset}`)) return null;
  const matches: SearchSymbol[] = [];
  for (const item of declarations) {
    if (filters.repos.length && !filters.repos.includes(item.repo)) continue;
    if (filters.path && item.path !== filters.path && !item.path.startsWith(`${filters.path}/`)) continue;
    if (!item.name.toLowerCase().includes(filters.query.toLowerCase())) continue;
    if (filters.name && item.name.toLowerCase() !== filters.name.toLowerCase()) continue;
    if (filters.kind && item.kind !== filters.kind.toLowerCase()) continue;
    if (filters.language && item.language !== filters.language.toLowerCase()) continue;
    const [owner, repo] = item.repo.split("/");
    const revision = filters.revision || repos.find(value => value.owner === owner && value.name === repo)?.branch;
    const tree = getRepoTree(owner, repo);
    if (!revision || !tree) continue;
    const root = getTreeRoot(tree, revision);
    const path = item.path.split("/");
    const file = root && findTreeNode(root, path);
    if (!file || file.kind !== "file") continue;
    matches.push({
      ...item, signature: file.lines[Number(item.line) - 1], oid: file.oid,
      href: `${treeHref(owner, repo, path, revision)}#L${item.line}`,
    });
  }
  if (cursor && offset >= matches.length) return null;
  const symbols = matches.slice(offset, offset + limit);
  const truncated = offset + symbols.length < matches.length;
  const next = truncated ? `s1.${fingerprint}.${offset + symbols.length}` : "";
  return { symbols, cursor: next, truncated, partial: false, indexLag: false };
}
