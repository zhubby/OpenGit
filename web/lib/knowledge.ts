/**
 * [INPUT]: Wiki 修订、讨论主题与回复的协议字段。
 * [OUTPUT]: 首屏与同源续页共用的类型、游标和分段编码的相对路径。
 * [POS]: 仓库知识协作的浏览器与服务端边界，所有 int64 保持十进制字符串。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { isSafeTreePath } from "./resource-routes";

type Revision = { author: string; updated: string; version: string; body: string };
export type WikiEntry = Revision & {
  path: string; title: string; action: "created" | "updated" | "deleted" | "restored"; sourceVersion: string;
};
export type WikiList = { pages: WikiEntry[]; next: string; snapshot: string };
export type WikiHistory = { versions: WikiEntry[]; next: string };
export type Reply = Revision & { id: string; created: string; replyTo: string };
export type Topic = Revision & {
  id: string; created: string; category: string; title: string; closed: boolean; answer: string;
};
export type Access = { demo: boolean; archived: boolean; login: string; role: number };

export function wikiPath(path: string) {
  return path.split("/").map(encodeURIComponent).join("/");
}

// App Router 的 catch-all 页面参数可能仍是百分号编码；先分段，再校验解码后的内容。
export function parseWikiPath(segments: string[]) {
  try {
    const parts = segments.map(decodeURIComponent);
    return isSafeTreePath(parts) && parts.every(part => !part.includes("%")) ? parts.join("/") : null;
  } catch { return null; }
}

// Forum 没有 next 字段。多取一条判断末页，续读从最后一条已展示记录开始。
export const forumLimit = 20;
export function forumBatch<T extends { id: string }>(rows: T[]) {
  return { rows: rows.slice(0, forumLimit), next: rows.length > forumLimit ? rows[forumLimit - 1].id : "0" };
}
