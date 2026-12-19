/**
 * [INPUT]: 已授权、已脱敏的动作审计页和当前事件游标。
 * [OUTPUT]: 真实事件、资源 ID、时间和基于服务端游标的分页入口。
 * [POS]: 真实 Admin 审计页面，不推断动作结果或合成拒绝记录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { ArrowLeft, ChevronRight, RefreshCw, ShieldCheck } from "lucide-react";
import type { AdminAuditPage } from "@/lib/admin/types";
import { adminCount, adminEventTime } from "./format";

export function LiveAdminAudit({ audit, after }: { audit: AdminAuditPage; after: string }) {
  return <>
    <a href="/admin/health" className="terminal-link inline-flex min-h-11 items-center gap-2"><ArrowLeft size={14} aria-hidden />Control plane health</a>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />ADMIN / SECURITY</p>
        <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Audit log</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Recorded OpenGit actions across the instance, ordered by increasing event ID.</p>
      </div>
      <span className="border border-primary px-2 py-1 text-xs text-primary">ADMIN SESSION · LIVE</span>
    </div>
    <section className="panel min-w-0" aria-label="Audit events">
      <header className="panel-heading flex-wrap gap-3">
        <h2 className="section-label"><ShieldCheck aria-hidden />Audit events <span className="text-primary">{audit.events.length}</span></h2>
        <a href={after === "0" ? "/admin/audit" : `/admin/audit?after=${encodeURIComponent(after)}`} aria-label="Refresh audit log" className="terminal-link inline-flex min-h-11 items-center gap-2 text-xs"><RefreshCw size={14} aria-hidden />Refresh</a>
      </header>
      <p className="border-b border-border px-4 py-3 text-xs leading-6 text-muted-foreground sm:px-5">This log projects recorded actions, actors and repository IDs. Raw event details and credentials are omitted. It does not represent every denied request or provide an action outcome.</p>
      <div className="divide-y divide-border">
        {audit.events.map(event => <article key={event.id} data-event-id={event.id} className="grid min-w-0 gap-3 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,1fr)_230px] lg:items-start">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-primary">{event.action}</p>
            <dl className="mt-2 grid min-w-0 gap-x-4 gap-y-1 text-xs sm:grid-cols-[72px_minmax(0,1fr)]">
              <dt className="text-muted-foreground">Actor</dt><dd className="break-words">{event.actor || "Unspecified"}</dd>
              <dt className="text-muted-foreground">Resource</dt><dd className="break-all">{event.repo ? `Repository ID ${event.repo}` : "Instance"}</dd>
              {event.number !== "0" && <><dt className="text-muted-foreground">Item</dt><dd className="break-words">#{adminCount(event.number)}</dd></>}
            </dl>
          </div>
          <div className="min-w-0 text-xs text-muted-foreground lg:text-right"><p className="break-words">Event {event.id}</p><p className="mt-1 break-words">{adminEventTime(event.created)}</p></div>
        </article>)}
        {!audit.events.length && <p role="status" className="p-6 text-sm text-muted-foreground">No recorded audit events after this cursor.</p>}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5">
        <p className="min-w-0 break-all text-xs text-muted-foreground">After event {after} · up to 50 events per page</p>
        <div className="flex flex-wrap gap-4">
          {after !== "0" && <a href="/admin/audit" aria-label="First audit page" className="terminal-link inline-flex min-h-11 items-center gap-1 text-xs"><ArrowLeft size={14} aria-hidden />First page</a>}
          {audit.nextCursor !== null
            ? <a href={`/admin/audit?after=${encodeURIComponent(audit.nextCursor)}`} aria-label="Next audit page" className="terminal-link inline-flex min-h-11 items-center gap-1 text-xs">Next page<ChevronRight size={14} aria-hidden /></a>
            : <span className="inline-flex min-h-11 items-center text-xs text-muted-foreground">End of recorded events</span>}
        </div>
      </footer>
      <p className="break-all border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">Event epoch {audit.epoch}. Saved cursors should be reset after an instance restore.</p>
    </section>
  </>;
}
