/**
 * [INPUT]: 共享通知摘要、数据源模式与收件箱分页和筛选。
 * [OUTPUT]: 当前语言的通知列表，按可见工作项类型跳到议题或合并请求，来源解析失败时保留未读。
 * [POS]: 首页与收件箱共用，按页起点和过滤条件替换数据并忽略迟到响应。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryHref } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime, useEventText } from "@/components/localized-data";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { PixelIcon } from "./pixel-icons";
import { ArrowRight, Check, CheckCheck } from "lucide-react";
import { notifications as fixtureNotifications } from "@/lib/fixtures";
import type { NotificationRecord } from "@/lib/notifications";
import { NotificationFailure, notificationPage, useDemo } from "./demo-state";
import { Button } from "./ui/button";

export function NotificationList({ compact = false, compactTitle = "unread", items = fixtureNotifications, maxItems }: { compact?: boolean; compactTitle?: "unread" | "pending"; items?: NotificationRecord[]; maxItems?: number }) {
  const t = useTranslations("notifications");
  const eventText = useEventText();
  function noticeText(item: NotificationRecord): string {
    if (item.event) return `${item.event.actor} ${eventText(item.event)}`;
    if (item.activity) return `${item.activity.actor} ${eventText(item.activity)}`;
    if (item.text === "You were added as a reviewer on a change") return t("added_reviewer");
    return item.text;
  }
  const router = useRouter();
  const { remote, notifications, unread, revision, markRead, markAllRead, refreshNotifications, removeNotification } = useDemo();
  const [onlyUnread, setOnlyUnread] = useState(compact);
  const [after, setAfter] = useState("0");
  const [previous, setPrevious] = useState<string[]>([]);
  const [page, setPage] = useState<{ items: NotificationRecord[]; nextAfter?: string } | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const sequence = useRef(0);

  useEffect(() => {
    if (!remote || compact) return;
    let controller: AbortController | undefined;
    let disposed = false;
    async function refresh() {
      if (disposed || document.visibilityState !== "visible") return;
      controller?.abort();
      controller = new AbortController();
      const ticket = ++sequence.current;
      try {
        const result = await notificationPage(after, onlyUnread, controller.signal);
        if (!disposed && ticket === sequence.current) { setPage(result); setError(""); }
      } catch (cause) {
        if (!disposed && ticket === sequence.current && !controller.signal.aborted) setError(t(cause instanceof NotificationFailure ? cause.kind : "notifications_could_not_be_refreshed"));
      }
    }
    setPage(null);
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    const visible = () => void refresh();
    document.addEventListener("visibilitychange", visible);
    return () => { disposed = true; sequence.current += 1; controller?.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [remote, compact, after, onlyUnread, revision, t]);

  const sourceItems = remote && !compact ? page?.items : items === fixtureNotifications ? notifications : items;
  const visibleItems = sourceItems?.filter(item => !onlyUnread || (remote ? item.unread : unread.includes(item.id))) ?? [];
  const nextAfter = page && page.items.length >= 50 ? page.nextAfter : undefined;

  async function read(item: NotificationRecord) {
    setError("");
    try { await markRead(item.id); }
    catch (cause) { setError(t(cause instanceof NotificationFailure ? cause.kind : "notification_could_not_be_marked_as_read")); }
  }
  async function readAll() {
    if (markingAll || !unread.length) return;
    setMarkingAll(true);
    setError("");
    try {
      await markAllRead();
      setPage(current => current && ({ ...current, items: current.items.map(item => ({ ...item, unread: false })) }));
    } catch (cause) {
      setError(t(cause instanceof NotificationFailure ? cause.kind : "notification_could_not_be_marked_as_read"));
    } finally { setMarkingAll(false); }
  }

  async function open(event: MouseEvent<HTMLAnchorElement>, item: NotificationRecord) {
    if (!remote) { void markRead(item.id); return; }
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const number = item.number && item.number !== "0" ? item.number : undefined;
      const query = number ? `?number=${encodeURIComponent(number)}` : "";
      const lookup = await fetch(`/api/repository-lookup/${encodeURIComponent(item.repositoryId ?? "")}${query}`, { cache: "no-store" });
      if ([403, 404].includes(lookup.status)) {
        removeNotification(item.id);
        setPage(current => current && ({ ...current, items: current.items.filter(candidate => candidate.id !== item.id) }));
        await refreshNotifications();
        return;
      }
      if (!lookup.ok) throw new Error(t("notification_source_is_unavailable"));
      const source = await lookup.json() as { data: { owner: string; name: string; kind?: string } };
      const { owner, name, kind } = source.data;
      let destination = repositoryHref(owner, name);
      if (number) {
        if (kind !== "issue" && kind !== "mr") throw new Error(t("notification_source_is_unavailable"));
        destination += `/${kind === "mr" ? "pulls" : "issues"}/${encodeURIComponent(number)}`;
      }
      await markRead(item.id);
      router.push(destination);
    } catch (cause) { setError(t(cause instanceof NotificationFailure ? cause.kind : "notification_source_is_unavailable")); }
    finally { setPending(false); }
  }

  const displayItems = maxItems === undefined ? visibleItems : visibleItems.slice(0, maxItems);
  return <section className="panel" aria-busy={!sourceItems && !error} aria-label={compact ? t(compactTitle === "pending" ? "pending_items" : "unread_notifications") : t("inbox")}>
    <div className="panel-heading">
      <h2 className="section-label">
        <PixelIcon name="inbox" />{compact ? t(compactTitle === "pending" ? "pending_items" : "unread") : t("inbox")}
        <span className="text-[var(--amber)]" role="status">{unread.length}</span>
      </h2>
      {compact ? <Link href="/notifications" className="terminal-link inline-flex items-center gap-1">{t("view_inbox")} <ArrowRight size={14} aria-hidden /></Link> :
        <div className="flex flex-wrap gap-1" role="group" aria-label={t("filter_notifications")}>
          {["All", "Unread"].map(label => <Button key={label} size="sm"
            aria-pressed={onlyUnread === (label === "Unread")}
            variant={onlyUnread === (label === "Unread") ? "default" : "ghost"}
            onClick={() => { setOnlyUnread(label === "Unread"); setAfter("0"); setPrevious([]); }}>{t(label)}</Button>)}
          <Button size="sm" variant="ghost" disabled={markingAll || !unread.length} onClick={() => void readAll()}>
            <CheckCheck aria-hidden />{t("mark_all_as_read")}
          </Button>
        </div>}
    </div>
    {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
    {sourceItems && !error && !visibleItems.length && <p role="status" className="flex items-center gap-3 p-5 text-sm text-muted-foreground"><CheckCheck size={16} aria-hidden />{t("all_caught_up")}</p>}
    {displayItems.map(item => {
      const isUnread = remote ? item.unread : unread.includes(item.id);
      return <div key={item.id} data-notification-id={item.id} className="flex items-center gap-2 border-b border-border px-4 last:border-b-0 hover:bg-muted sm:px-5">
        <Link href={item.href} onClick={event => void open(event, item)} aria-disabled={pending || undefined} className="flex min-w-0 flex-1 gap-3 py-4 text-[13px] leading-5 hover:text-primary">
          <span className={isUnread ? "mt-1.5 size-2 shrink-0 bg-[var(--amber)]" : "mt-1.5 size-2 shrink-0 border border-border"} aria-hidden />
          <span><span className={!isUnread ? "text-muted-foreground" : ""}>{noticeText(item)}</span>
            <span className="mt-1 block text-xs text-muted-foreground">
              {item.repositoryId ? t("repository_event") : item.href.split("/").slice(1, 3).join("/").replace(/^~/, "")} · <DisplayTime value={item.time} />
              {!compact && (isUnread ? t("unread_label") : t("read"))}
            </span>
          </span>
        </Link>
        {isUnread && <Button size="icon" variant="ghost" title={t("mark_as_read")}
          aria-label={t("mark_as_read_item", {text: noticeText(item)})} onClick={() => void read(item)}><Check aria-hidden /></Button>}
      </div>;
    })}
    {remote && !compact && <nav aria-label={t("notification_pages")} className="flex justify-between gap-3 p-4">
      <Button variant="ghost" disabled={!previous.length} onClick={() => { setAfter(previous[previous.length - 1]); setPrevious(values => values.slice(0, -1)); }}>{t("previous_notifications")}</Button>
      <Button variant="ghost" disabled={!nextAfter} onClick={() => { if (nextAfter) { setPrevious(values => [...values, after]); setAfter(nextAfter); } }}>{t("next_notifications")}</Button>
    </nav>}
  </section>;
}
