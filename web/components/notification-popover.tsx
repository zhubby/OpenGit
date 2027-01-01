/**
 * [INPUT]: 共享通知状态、当前未读数量和导入任务查询结果。
 * [OUTPUT]: 顶栏最近五条仓库事件与导入结果，以及进行中任务的直达入口。
 * [POS]: 全局顶栏铃铛的交互内容，通知写入仍由共享状态和 BFF 负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Bell, Check, ChevronRight, LoaderCircle } from "lucide-react";
import { DisplayTime, useNoticeText } from "@/components/localized-data";
import { notificationCursor, notificationFromImport, notificationFromRemote, notificationPath, type NotificationData, type NotificationRecord } from "@/lib/notifications";
import { useDemo } from "@/components/demo-state";

type ImportJob = { id: string; owner: string; name: string; state: string };
const progress: Record<string, number> = {
  queued: 5, checking: 20, ready: 35, downloading: 50, creating: 60,
  publishing: 75, verifying: 85, history: 92,
};

function HeaderMenu({ children, onToggle }: { children: React.ReactNode; onToggle?: (open: boolean) => void }) {
  const [root, setRoot] = useState<HTMLDetailsElement | null>(null);
  useEffect(() => {
    if (!root) return;
    const element = root;
    function dismissOutside(event: Event) {
      if (element.open && event.target instanceof Node && !element.contains(event.target)) element.open = false;
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [root]);
  return <details ref={setRoot} className="group relative select-none" onToggle={event => onToggle?.(event.currentTarget.open)} onKeyDown={event => {
    if (event.key === "Escape" && event.currentTarget.open) {
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }
  }}>{children}</details>;
}

export function NotificationPopover({ unread, active }: { unread: number; active: boolean }) {
  const t = useTranslations("notifications");
  const common = useTranslations("common");
  const imports = useTranslations("imports");
  const noticeText = useNoticeText();
  const { remote, notifications, unread: unreadIds, markRead } = useDemo();
  const [open, setOpen] = useState(false);
  const [remoteItems, setRemoteItems] = useState<NotificationRecord[]>([]);
  const [jobs, setJobs] = useState<ImportJob[]>([]);

  useEffect(() => {
    if (!open || !remote) return;
    let disposed = false;
    let controller: AbortController | undefined;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      try {
        let latest: NotificationRecord[] = [];
        let results: NotificationRecord[] = [];
        let after = "0";
        while (!disposed) {
          const response = await fetch(notificationPath(after, false, 200), { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error();
          const result = await response.json() as { data: NotificationData; meta?: { nextAfter?: string } };
          if (after === "0") results = (result.data.imports ?? []).slice(0, 5).map(notificationFromImport);
          const page = result.data.notifications.map(notificationFromRemote);
          latest = [...latest, ...page].slice(-5);
          const next = notificationCursor(page, after, result.meta?.nextAfter, 200);
          if (!next) break;
          after = next;
        }
        if (disposed) return;
        setRemoteItems([...results, ...latest.reverse()].sort((a, b) => b.time.localeCompare(a.time)).slice(0, 5));
        const taskResponse = await fetch("/api/imports/active", { cache: "no-store", signal: controller.signal });
        const taskData = taskResponse.ok ? await taskResponse.json() as { data?: { jobs?: ImportJob[] } } : undefined;
        if (!disposed) setJobs(taskData?.data?.jobs ?? []);
      } catch { /* 顶栏预览失败时保留上一份内容，收件箱仍可重试。 */ }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); };
  }, [open, remote]);

  const items = remote ? remoteItems : notifications.slice(-5).reverse();
  const read = (item: NotificationRecord) => {
    if (remote ? item.unread : unreadIds.includes(item.id)) void markRead(item.id).catch(() => undefined);
  };
  return <HeaderMenu onToggle={setOpen}>
    <summary role="button" aria-label={unread ? t("notificationsCount", { count: unread }) : t("notifications")} aria-haspopup="dialog" title={unread ? common("unread", { count: unread }) : common("notifications")}
      className="global-top-bar__icon-button cursor-pointer list-none relative text-muted-foreground hover:bg-muted hover:text-foreground group-open:border-primary group-open:text-primary aria-[current]:border-primary aria-[current]:text-primary" aria-current={active ? "page" : undefined}>
      <Bell size={18} aria-hidden />
      {unread > 0 && <span aria-hidden className="absolute right-0 top-0 flex h-3.5 min-w-3.5 items-center justify-center bg-primary px-1 text-[9px] font-semibold leading-none text-primary-foreground">{unread > 99 ? "99+" : unread}</span>}
    </summary>
    <div role="dialog" aria-label={t("notifications")} className="panel absolute right-0 z-40 mt-2 max-h-[calc(100dvh-5rem)] w-[min(23rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain p-0 text-[13px] shadow-2xl max-sm:fixed max-sm:top-12 max-sm:right-4">
      <div className="flex items-center justify-between border-b border-border bg-[#14201b] px-3 py-3">
        <h2 className="font-semibold">{t("notifications")}</h2>
        <Link href="/notifications" onClick={event => {
          const menu = event.currentTarget.closest("details");
          if (menu) menu.open = false;
        }} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">{t("view_inbox")} <ChevronRight size={14} aria-hidden /></Link>
      </div>
      {items.length ? <div className="divide-y divide-border">
        {items.map(item => <Link key={item.id} href={item.href} onClick={event => {
          const menu = event.currentTarget.closest("details");
          if (menu) menu.open = false;
          read(item);
        }} className="flex min-w-0 gap-2 px-3 py-3 hover:bg-muted">
          <span className={(remote ? item.unread : unreadIds.includes(item.id)) ? "mt-1.5 size-2 shrink-0 bg-[var(--amber)]" : "mt-1.5 size-2 shrink-0 border border-border"} aria-hidden />
          <span className="min-w-0"><span className="block truncate">{noticeText(item)}</span><span className="mt-1 block text-xs text-muted-foreground"><DisplayTime value={item.time} /></span></span>
        </Link>)}
      </div> : <p className="px-3 py-4 text-sm text-muted-foreground">{t("all_caught_up")}</p>}
      {jobs.length > 0 && <section className="border-t border-border" aria-label={t("pending_tasks")}>
        <h3 className="flex items-center gap-2 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-primary"><LoaderCircle size={14} aria-hidden />{t("pending_tasks")}</h3>
        <div className="divide-y divide-border">
          {jobs.map(job => { const value = progress[job.state] ?? 10; return <Link key={job.id} href={"/new/import?job=" + job.id} onClick={event => {
            const menu = event.currentTarget.closest("details");
            if (menu) menu.open = false;
          }} className="block px-3 py-3 hover:bg-muted">
            <div className="flex items-center justify-between gap-2"><span className="truncate">{job.owner}/{job.name}</span><span className="shrink-0 text-xs text-muted-foreground">{value}%</span></div>
            <div className="mt-2 h-1 bg-muted"><div className="h-full bg-primary" style={{ width: `${value}%` }} /></div>
            <span className="mt-1 block text-xs text-muted-foreground">{imports(`stage_${job.state}`)}</span>
          </Link>; })}
        </div>
      </section>}
      {!jobs.length && remote && <div className="border-t border-border px-3 py-3 text-xs text-muted-foreground"><Check size={14} className="mr-1 inline text-primary" aria-hidden />{t("no_pending_tasks")}</div>}
    </div>
  </HeaderMenu>;
}
