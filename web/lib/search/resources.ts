/**
 * [INPUT]: SearchResources 或 RunSavedResourcesSearch 返回的协议消息和请求引用。
 * [OUTPUT]: 统一的资源摘要、站内深链、行号与不透明续读游标。
 * [POS]: 普通查询和保存查询共用的服务端投影，代码行号来自协议的 number。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { isCommitOid } from "@/lib/commit-links";
import { releaseRouteKey } from "@/lib/releases-live/contracts";
import { isSafeTreePath, treeHref } from "@/lib/tree";

const kinds = ["repository", "code", "issue", "merge_request", "release", "wiki", "snippet", "organization", "user"] as const;
export type SearchResource = {
  kind: typeof kinds[number];
  repo: string;
  title: string;
  summary: string;
  href: string;
  path?: string;
  line?: string;
  snippet?: string;
  oid?: string;
  number?: string;
  updated?: string;
  score?: number;
};

function projectResource(value: unknown, revision: string): SearchResource {
  const item = value as Record<string, unknown>;
  const kind = kinds.find(key => key === (item.kind === "mr" ? "merge_request" : item.kind));
  if (kind === "organization" || kind === "user") {
    const name = String(item.name ?? item.login ?? item.title ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name)) throw new Error("Invalid directory search resource");
    return {
      kind,
      repo: name,
      title: String(item.title ?? (kind === "organization" ? name : `@${name}`)),
      summary: String(item.summary ?? item.description ?? ""),
      href: kind === "organization" ? `/orgs/${encodeURIComponent(name)}` : `/users/${encodeURIComponent(name)}`,
      score: typeof item.score === "number" && Number.isFinite(item.score) ? item.score : undefined,
    };
  }
  const repo = String(item.repo ?? "");
  const [owner, name, ...extra] = repo.split("/");
  if (!kind || !owner || !name || extra.length || !isSafeTreePath([owner, name])) throw new Error("Invalid search resource");
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const number = String(item.number ?? "");
  const path = String(item.path ?? "");
  const oid = String(item.oid ?? "");
  const snippet = String(item.snippet ?? "");
  const title = String(item.title ?? "");
  const summary = String(item.summary || snippet);
  const score = typeof item.score === "number" && Number.isFinite(item.score) ? item.score : undefined;
  const common = { kind, repo, title, summary, path, snippet, number, oid, score };
  if (kind === "code") {
    const line = String(item.line || number);
    const segments = path.split("/");
    if (!/^[1-9]\d*$/.test(line) || !isSafeTreePath(segments)) throw new Error("Invalid code location");
    // oid 是 blob。若上游提供固定提交，优先于用户检索时的分支名。
    const ref = new URL(String(item.url || item.href || ""), "https://opengit.invalid").searchParams.get("ref");
    const branch = revision === "HEAD" ? "" : revision.replace(/^refs\/heads\//, "");
    const file = treeHref(owner, name, segments, isCommitOid(ref) ? ref : branch);
    return { ...common, line, title: `${repo}/${path}`, summary: snippet, href: `${file.replace(/\?ref=$/, "")}#L${line}` };
  }
  if (kind === "issue" || kind === "merge_request") {
    if (!/^[1-9]\d*$/.test(number)) throw new Error("Invalid issue or merge request");
    return { ...common, href: `${base}/${kind === "issue" ? "issues" : "pulls"}/${number}` };
  }
  if (kind === "release") {
    const prefix = `${base}/releases/`;
    const url = String(item.href || item.url || "");
    const tag = oid || (url.startsWith(prefix) ? url.slice(prefix.length) : "");
    if (!tag) throw new Error("Invalid release");
    return { ...common, title: title || tag, href: prefix + releaseRouteKey(tag) };
  }
  if (kind === "wiki" || kind === "snippet") {
    const parts = kind === "wiki" ? path.split("/") : [oid];
    if (!isSafeTreePath(parts)) throw new Error("Invalid knowledge resource");
    return { ...common, href: `${base}/${kind === "wiki" ? "wiki" : "snippets"}/${parts.map(encodeURIComponent).join("/")}` };
  }
  return { ...common, href: base };
}

export function projectResources(response: Record<string, unknown>, revision: string) {
  const results = Array.isArray(response.results) ? response.results.map(value => projectResource(value, revision)) : [];
  const cursor = String(response.nextCursor ?? response.next_cursor ?? "");
  const truncated = Boolean(response.truncated);
  if (Boolean(cursor) !== truncated || Buffer.byteLength(cursor) > 4096 || /[\u0000-\u001f\u007f]/.test(cursor)) {
    throw new Error("Invalid search cursor");
  }
  return {
    results, cursor, next: cursor, truncated,
    partial: Boolean(response.partial), indexLag: Boolean(response.indexLag ?? response.index_lag),
  };
}
