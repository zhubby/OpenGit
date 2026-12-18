/**
 * [INPUT]: 管理员健康快照与脱敏审计事件样例。
 * [OUTPUT]: 可切换的管理视角、指标条和审计过滤/分页面板。
 * [POS]: P1 管理页面的客户端交互，拒绝普通用户访问的能力在正式 BFF 实现。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useMemo, useState } from "react";
import { Activity, Check, ChevronLeft, ChevronRight, CircleAlert, Database, Gauge, KeyRound, Server, ShieldCheck } from "lucide-react";
import type { AuditEvent, HealthSnapshot } from "@/lib/directory";
import { Button } from "@/components/ui/button";

export function AdminMetricStrip({ snapshot }: { snapshot: HealthSnapshot }) {
  const metrics = [
    ["Requests", snapshot.requests.toLocaleString(), "all time", Activity],
    ["Errors", snapshot.errors.toLocaleString(), "projection", CircleAlert],
    ["Active streams", snapshot.activeStreams.toString(), "of 8 upstream", Gauge],
    ["Free storage", snapshot.freeStorage, "available", Database],
  ] as const;
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{metrics.map(([label, value, hint, Icon]) => <div key={label} className="panel p-4"><div className="flex items-center justify-between text-xs text-muted-foreground"><span>{label}</span><Icon size={16} className="text-primary" aria-hidden /></div><p className="mt-3 font-pixel text-2xl text-foreground">{value}</p><p className="mt-1 text-xs text-muted-foreground">{hint}</p></div>)}</div>;
}

export function AdminRoleSwitch({ role: controlledRole, onRoleChange }: { role?: "admin" | "member"; onRoleChange?: (role: "admin" | "member") => void } = {}) {
  const [role, setRole] = useState<"admin" | "member">("admin");
  const activeRole = controlledRole ?? role;
  const selectRole = (nextRole: "admin" | "member") => {
    if (controlledRole === undefined) setRole(nextRole);
    onRoleChange?.(nextRole);
  };
  return <div className="panel flex flex-wrap items-center justify-between gap-3 p-4" aria-label="Admin demo role"><div><p className="text-xs uppercase tracking-widest text-primary">AUTH GATE · DEMO</p><p className="mt-2 text-xs text-muted-foreground">Preview the P1 admin projection boundary.</p></div><div className="flex gap-1" role="group" aria-label="Admin role preview"><Button size="sm" variant={activeRole === "admin" ? "default" : "ghost"} aria-pressed={activeRole === "admin"} onClick={() => selectRole("admin")}><ShieldCheck aria-hidden />Admin</Button><Button size="sm" variant={activeRole === "member" ? "default" : "ghost"} aria-pressed={activeRole === "member"} onClick={() => selectRole("member")}><KeyRound aria-hidden />Member</Button></div><p role="status" className="w-full text-xs text-muted-foreground">{activeRole === "admin" ? "alice · full personal session · admin projection available" : "alice · full personal session · admin endpoint would return 403"}</p></div>;
}

export function AuditTable({ events }: { events: AuditEvent[] }) {
  const [category, setCategory] = useState("all");
  const [page, setPage] = useState(0);
  const pageSize = 4;
  const filtered = useMemo(() => events.filter((event) => category === "all" || event.category === category), [events, category]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const rows = filtered.slice(page * pageSize, (page + 1) * pageSize);
  function chooseCategory(value: string) { setCategory(value); setPage(0); }
  return <section className="panel" aria-label="Audit events"><header className="panel-heading"><h2 className="section-label"><ShieldCheck aria-hidden />Audit events <span className="text-[var(--amber)]">{filtered.length}</span></h2><select aria-label="Filter audit category" value={category} onChange={(event) => chooseCategory(event.target.value)} className="panel px-2 py-1 text-xs"><option value="all">All categories</option><option value="identity">Identity</option><option value="repository">Repository</option><option value="policy">Policy</option><option value="system">System</option></select></header><p className="border-b border-border px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">Public action, actor and resource projection. Credentials, event detail and internal paths are omitted.</p><div className="divide-y divide-border">{rows.map((event) => <article key={event.id} className="grid gap-2 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_130px_90px] sm:items-center sm:px-5"><div className="min-w-0"><p className="flex flex-wrap items-center gap-2 text-sm font-semibold"><span className={event.outcome === "allowed" ? "text-primary" : "text-[var(--red)]"}>{event.action}</span>{event.outcome === "allowed" ? <Check size={14} aria-label="Allowed" /> : <CircleAlert size={14} aria-label="Denied" />}</p><p className="mt-1 break-words text-xs text-muted-foreground">{event.actor} · {event.resource}</p></div><span className="text-xs text-muted-foreground">{event.category}</span><time className="text-xs text-muted-foreground sm:text-right">{event.created}</time></article>)}{!rows.length && <p className="p-6 text-sm text-muted-foreground">No audit events match this category.</p>}</div><footer className="flex items-center justify-between border-t border-border px-4 py-3 sm:px-5"><span className="text-xs text-muted-foreground">Page {page + 1} / {pages}</span><div className="flex gap-1"><Button size="icon" variant="ghost" aria-label="Previous audit page" disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}><ChevronLeft aria-hidden /></Button><Button size="icon" variant="ghost" aria-label="Next audit page" disabled={page >= pages - 1} onClick={() => setPage(Math.min(pages - 1, page + 1))}><ChevronRight aria-hidden /></Button></div></footer></section>;
}

export function HealthStatus({ snapshot }: { snapshot: HealthSnapshot }) {
  return <div className="panel flex flex-wrap items-center gap-3 p-4"><span className="grid size-9 place-items-center border border-primary text-primary"><Server size={17} aria-hidden /></span><div className="min-w-0 flex-1"><p className="text-sm font-semibold">Control plane ready</p><p className="mt-1 text-xs text-muted-foreground">v{snapshot.version} · sampled {snapshot.sampledAt}</p></div><span className="flex items-center gap-2 border border-primary px-2 py-1 text-xs text-primary"><span className="size-1.5 bg-primary" aria-hidden />READY</span></div>;
}
