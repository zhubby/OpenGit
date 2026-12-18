/**
 * [INPUT]: 演示通知列表和跨页共享的未读 ID。
 * [OUTPUT]: 首页未读摘要、收件箱切换、单条已读和来源跳转。
 * [POS]: 工作区与通知页面共用，未调用服务端写操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useState } from "react";
import { PixelIcon } from "./pixel-icons";
import { ArrowRight, Check, CheckCheck } from "lucide-react";
import { notifications as fixtureNotifications, type Notification } from "@/lib/fixtures";
import { useDemo } from "./demo-state";
import { Button } from "./ui/button";

export function NotificationList({ compact = false, items = fixtureNotifications }: { compact?: boolean; items?: Notification[] }) {
  const { notifications, unread, markRead } = useDemo();
  const sourceItems = items === fixtureNotifications ? notifications : items;
  const [onlyUnread, setOnlyUnread] = useState(compact);
  const visibleItems = sourceItems.filter(item => !onlyUnread || unread.includes(item.id));

  return <section className="panel" aria-label={compact ? "Unread notifications" : "Inbox"}>
    <div className="panel-heading">
      <h2 className="section-label">
        <PixelIcon name="inbox" />{compact ? "Unread" : "Inbox"}
        <span className="text-[var(--amber)]" role="status">{unread.length}</span>
      </h2>
      {compact ? <Link href="/notifications" className="terminal-link inline-flex items-center gap-1">View inbox <ArrowRight size={14} aria-hidden /></Link> :
        <div className="flex gap-1" role="group" aria-label="Filter notifications">
          {["All", "Unread"].map(label => <Button key={label} size="sm"
            aria-pressed={onlyUnread === (label === "Unread")}
            variant={onlyUnread === (label === "Unread") ? "default" : "ghost"}
            onClick={() => setOnlyUnread(label === "Unread")}>{label}</Button>)}
        </div>}
    </div>
    {!visibleItems.length && <p role="status" className="flex items-center gap-3 p-5 text-sm text-muted-foreground"><CheckCheck size={16} aria-hidden />All caught up.</p>}
    {visibleItems.map(item => {
      const isUnread = unread.includes(item.id);
      return <div key={item.id} className="flex items-center gap-2 border-b border-border px-4 last:border-b-0 hover:bg-muted sm:px-5">
        <Link href={item.href} onClick={() => markRead(item.id)} className="flex min-w-0 flex-1 gap-3 py-4 text-[13px] leading-5 hover:text-primary">
          <span className={isUnread ? "mt-1.5 size-2 shrink-0 bg-[var(--amber)]" : "mt-1.5 size-2 shrink-0 border border-border"} aria-hidden />
          <span><span className={!isUnread ? "text-muted-foreground" : ""}>{item.text}</span>
            <span className="mt-1 block text-xs text-muted-foreground">
              {item.href.split("/").slice(2, 4).join("/")} · {item.time}
              {!compact && (isUnread ? " · Unread" : " · Read")}
            </span>
          </span>
        </Link>
        {isUnread && <Button size="icon" variant="ghost" title="Mark as read"
          aria-label={"Mark as read: " + item.text} onClick={() => markRead(item.id)}><Check aria-hidden /></Button>}
      </div>;
    })}
  </section>;
}
