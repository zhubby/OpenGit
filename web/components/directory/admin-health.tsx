/**
 * [INPUT]: 脱敏健康快照和管理员角色演示状态。
 * [OUTPUT]: 管理员健康面板或 403 访问提示。
 * [POS]: P1 admin 健康页面的客户端角色预览。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import Link from "next/link";
import { Activity, ArrowRight, Gauge, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { AdminMetricStrip, AdminRoleSwitch, HealthStatus } from "@/components/directory/admin-panels";
import type { HealthSnapshot } from "@/lib/directory";

export function AdminHealthView({ snapshot }: { snapshot: HealthSnapshot }) {
  const [role, setRole] = useState<"admin" | "member">("admin");
  const isAdmin = role === "admin";
  return <>
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />ADMIN / CONTROL PLANE</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Health</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">A fixed, privacy-safe projection of the OpenGit instance and its active streams.</p></div><span className="border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]">ADMIN SESSION · DEMO</span></div>
    <div className="grid gap-4"><AdminRoleSwitch role={role} onRoleChange={setRole} />{isAdmin ? <HealthStatus snapshot={snapshot} /> : <section className="panel border-[var(--red)] p-5" aria-label="Admin access required"><p className="text-sm font-semibold text-[var(--red)]">Admin access required</p><p className="mt-2 text-xs leading-6 text-muted-foreground">The control-plane health projection is restricted to administrator sessions. The API would return 403 for this member session.</p></section>}</div>
    {isAdmin && <><div className="my-6"><AdminMetricStrip snapshot={snapshot} /></div><div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]"><section className="panel" aria-label="Control plane metrics"><header className="panel-heading"><h2 className="section-label"><Activity aria-hidden />Runtime telemetry</h2><span className="text-xs text-muted-foreground">SAMPLED · {snapshot.sampledAt}</span></header><dl className="grid gap-4 p-5 text-sm sm:grid-cols-2"><div><dt className="text-xs text-muted-foreground">Uptime</dt><dd className="mt-1 font-semibold">{snapshot.uptime}</dd></div><div><dt className="text-xs text-muted-foreground">P95 latency</dt><dd className="mt-1 font-semibold">{snapshot.p95}</dd></div><div><dt className="text-xs text-muted-foreground">Active streams</dt><dd className="mt-1 font-semibold">{snapshot.activeStreams} <span className="font-normal text-muted-foreground">/ 8 shared upstream</span></dd></div><div><dt className="text-xs text-muted-foreground">Compatibility</dt><dd className="mt-1 font-semibold text-primary">PROTO 1.7 · OK</dd></div></dl></section><aside className="panel p-5"><p className="flex items-center gap-2 text-sm font-semibold"><Gauge size={17} className="text-primary" aria-hidden />Admin tools</p><p className="mt-3 text-xs leading-6 text-muted-foreground">Audit actions separately from runtime telemetry. Secrets, database paths, token IDs and raw event detail are intentionally omitted.</p><div className="mt-5 grid gap-2"><Link className="terminal-link flex items-center justify-between border-t border-border pt-3" href="/admin/audit">Open audit log <ArrowRight size={14} aria-hidden /></Link><Link className="terminal-link flex items-center justify-between border-t border-border pt-3" href="/orgs">Review organizations <ArrowRight size={14} aria-hidden /></Link></div></aside></div></>}
  </>;
}
