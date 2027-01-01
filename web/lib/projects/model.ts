/**
 * [INPUT]: 已确认的所有者、项目状态、列与工作项摘要。
 * [OUTPUT]: 项目链接、列表和看板使用的精简字段，保留十进制 ID。
 * [POS]: 项目目录、详情及客户端写入结果共用，不向看板传递正文和附件。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { projectCounter } from "@/lib/opengit/contracts";

export type Project = {
  id: string; owner: string; name: string; description: string; updated: string; closed: boolean;
};
export type Column = { id: string; name: string };
export type Card = {
  id: string; repo: string; number: string; column: string; note: string;
  title: string; kind: "issue" | "mr" | null; state: string; labels: string[];
};
export type ProjectScope = { owner: string; closed: boolean };

export function projectsHref(owner: string, closed = false) {
  const query = new URLSearchParams();
  if (owner) query.set("owner", owner);
  if (closed) query.set("closed", "1");
  return "/projects" + (query.size ? "?" + query : "");
}

export function boardHref(id: string) {
  return "/projects/" + encodeURIComponent(id);
}

export function projectSummary(row: Record<string, unknown>): Project {
  return {
    id: String(row.id), owner: String(row.owner), name: String(row.name), description: String(row.description ?? ""),
    updated: projectCounter(row.updated), closed: row.closed === true,
  };
}

export function cardSummary(row: Record<string, unknown>): Card {
  const item = (row.item ?? {}) as Record<string, unknown>;
  return {
    id: projectCounter(row.id), column: projectCounter(row.column), repo: String(row.repo),
    number: projectCounter(row.number), note: String(row.note ?? ""), title: String(item.title ?? ""),
    kind: item.kind === "mr" || item.kind === "issue" ? item.kind : null,
    state: String(item.state ?? "").toLowerCase(),
    labels: Array.isArray(item.labels) ? item.labels.filter((label): label is string => typeof label === "string") : [],
  };
}
