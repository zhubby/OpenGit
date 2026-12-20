/**
 * [INPUT]: BFF 通知安全摘要、已读状态和分页游标。
 * [OUTPUT]: 结构化事件、通知展示记录与 int64 续读校验，稳定仓库 ID 只供同源解析。
 * [POS]: 服务端首屏与客户端轮询共用的纯通知映射。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type NotificationEvent = { id: string; repo: string; number: string; actor: string; action: string; created: string };
export type RemoteNotice = { event: NotificationEvent; read: boolean };
export type WorkspaceNotification = { id: string; text: string; time: string; unread: boolean; href: string; repositoryId?: string; number?: string; event?: NotificationEvent; activity?: { actor: string; action: string; number?: string; branch?: string; count?: number } };

export function notificationFromRemote({ event, read }: RemoteNotice): WorkspaceNotification {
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

export function notificationCursor(items: WorkspaceNotification[], after: string, nextAfter?: string): string | null {
  const valid = (value: string) => /^(?:0|[1-9]\d*)$/.test(value) && BigInt(value) <= BigInt("9223372036854775807");
  if (!valid(after)) throw new Error("Notification page has an invalid starting cursor.");
  let last = BigInt(after);
  for (const item of items) {
    if (!valid(item.id) || BigInt(item.id) <= last) throw new Error("Notification page did not advance in ascending order.");
    last = BigInt(item.id);
  }
  if (items.length < 50) return null;
  if (!nextAfter || !valid(nextAfter) || BigInt(nextAfter) !== last) throw new Error("Notification page has an invalid continuation cursor.");
  return nextAfter;
}
