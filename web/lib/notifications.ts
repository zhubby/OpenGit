/**
 * [INPUT]: BFF 仓库事件、本人导入结果、已读状态和分页游标。
 * [OUTPUT]: 统一展示记录和分页，按各自方向校验两类 int64 游标，导入通知优先展示。
 * [POS]: 服务端首屏与客户端轮询共用的纯通知映射。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ImportNotice } from "./imports/storage";
import { canRetry } from "./imports/stages";
import { repositoryHref } from "./resource-routes";

export type NotificationEvent = { id: string; repo: string; number: string; actor: string; action: string; created: string };
export type RemoteNotice = { event: NotificationEvent; read: boolean };
export type NotificationData = { notifications: RemoteNotice[]; imports?: ImportNotice[]; moreImports?: boolean; importsUnavailable?: boolean };
export type NotificationRecord = { id: string; text: string; time: string; unread: boolean; href: string; repositoryId?: string; number?: string; event?: NotificationEvent; importState?: ImportNotice["state"]; activity?: { actor: string; action: string; number?: string; branch?: string; count?: number } };

export function notificationFromRemote({ event, read }: RemoteNotice): NotificationRecord {
  return {
    id: event.id,
    event,
    text: `${event.actor} ${event.action}${event.number !== "0" ? ` #${event.number}` : ""}`,
    time: new Date(Number(event.created) * 1000).toISOString(),
    unread: !read,
    href: "/notifications",
    repositoryId: event.repo,
    number: event.number,
  };
}

export function notificationFromImport({ id, state, owner, name, job, updated, read }: ImportNotice): NotificationRecord {
  const href = state === "done" ? repositoryHref(owner, name)
    : canRetry(state) ? "/new/import?job=" + encodeURIComponent(job) : "/new/import";
  return { id, importState: state, text: owner + "/" + name, time: new Date(updated).toISOString(), unread: !read, href };
}

export function notificationCursor(items: NotificationRecord[], after: string, nextAfter?: string, limit = 50): string | null {
  const valid = (value: string) => /^(?:0|[1-9]\d*)$/.test(value) && BigInt(value) <= BigInt("9223372036854775807");
  if (!valid(after)) throw new Error("Notification page has an invalid starting cursor.");
  let last = BigInt(after);
  for (const item of items) {
    if (!valid(item.id) || BigInt(item.id) <= last) throw new Error("Notification page did not advance in ascending order.");
    last = BigInt(item.id);
  }
  if (items.length < limit) return null;
  if (!nextAfter || !valid(nextAfter) || BigInt(nextAfter) !== last) throw new Error("Notification page has an invalid continuation cursor.");
  return nextAfter;
}

// 导入结果按新到旧排列，读完后按原顺序续读仓库事件。传给上游的 after 始终是原始事件 ID。
export function notificationPath(cursor: string, unread: boolean, limit = 50) {
  const before = cursor.startsWith("import:") ? cursor.slice("import:".length) : "";
  const query = new URLSearchParams({ after: before ? "0" : cursor, limit: String(limit), unread: String(unread) });
  if (before) query.set("beforeImport", before);
  return "/api/notifications?" + query;
}

export function inboxPage(data: NotificationData, cursor: string, nextAfter?: string) {
  const before = cursor.startsWith("import:") ? cursor.slice("import:".length) : "";
  const events = data.notifications.map(notificationFromRemote);
  const nextEvent = notificationCursor(events, before ? "0" : cursor, nextAfter);
  const imports = (data.imports ?? []).map(notificationFromImport);
  let last = before ? BigInt(before) : BigInt("9223372036854775808");
  for (const item of imports) {
    const id = item.id.slice("import:".length);
    if (!/^import:[1-9]\d*$/.test(item.id) || BigInt(id) >= last) throw new Error("Invalid import notification order.");
    last = BigInt(id);
  }
  const available = 50 - imports.length;
  if (available < 0 || (data.moreImports && available > 0) || (imports.length && !before && cursor !== "0")) {
    throw new Error("Invalid import notification page.");
  }
  const items = [...imports, ...events.slice(0, available)];
  const next = data.moreImports || events.length > available ? items.at(-1)?.id : nextEvent;
  return { items, nextAfter: next ?? undefined, importsUnavailable: data.importsUnavailable };
}
