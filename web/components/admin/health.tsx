/**
 * [INPUT]: 已经服务端授权和脱敏的真实健康统计与运行监控。
 * [OUTPUT]: 实际就绪状态、实例规模、流量计数、磁盘和采样信息。
 * [POS]: 真实 Admin 健康页面，不含演示角色切换和样例指标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { Activity, ArrowRight, Database, Gauge, RefreshCw, Server, ShieldCheck } from "lucide-react";
import type { AdminHealth } from "@/lib/admin/types";
import { adminBytes, adminCount, adminLatency, adminUptime } from "./format";

export function LiveAdminHealth({ health }: { health: AdminHealth }) {
  const compatibility = health.compatible === null ? "Not configured" : health.compatible ? "Compatible" : "Version mismatch";
  const metrics = [
    ["Requests", adminCount(health.requests), "since process start"],
    ["Errors", adminCount(health.errors), "since process start"],
    ["Active streams", adminCount(health.activeStreams), "of 8 shared upstream slots"],
    ["Free storage", adminBytes(health.freeBytes), `${adminCount(health.freeBytes)} bytes available`],
  ];
  return <>
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />ADMIN / CONTROL PLANE</p>
        <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Health</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Live OpenGit instance statistics and runtime telemetry. Reload to collect a new sample.</p>
      </div>
      <span className="border border-primary px-2 py-1 text-xs text-primary">ADMIN SESSION · LIVE</span>
    </div>
    <section className="panel flex flex-wrap items-center gap-3 p-4" aria-label="Control plane health">
      <span className="grid size-9 place-items-center border border-primary text-primary"><Server size={17} aria-hidden /></span>
      <div className="min-w-[160px] flex-1">
        <p className="text-sm font-semibold">{health.ready ? "Control plane ready" : "Control plane unavailable"}</p>
        <p className="mt-1 break-words text-xs text-muted-foreground">v{health.version} · {health.database} · schema {health.schemaVersion}</p>
      </div>
      <span role="status" className={`border px-2 py-1 text-xs ${health.ready ? "border-primary text-primary" : "border-[var(--red)] text-[var(--red)]"}`}>{health.ready ? "READY" : "UNAVAILABLE"}</span>
      <a href="/admin/health" aria-label="Refresh health data" className="terminal-link inline-flex min-h-11 items-center gap-2 text-xs"><RefreshCw size={14} aria-hidden />Refresh</a>
    </section>
    <section aria-label="Instance metrics" className="my-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {metrics.map(([label, value, hint]) => <div key={label} className="panel min-w-0 p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-3 break-words font-pixel text-2xl text-foreground">{value}</p><p className="mt-1 break-words text-xs text-muted-foreground">{hint}</p></div>)}
    </section>
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <section className="panel min-w-0" aria-label="Runtime telemetry">
        <header className="panel-heading flex-wrap gap-3"><h2 className="section-label"><Activity aria-hidden />Runtime telemetry</h2><span className="break-words text-xs text-muted-foreground">SAMPLED · {health.sampledAt ?? "Not provided by upstream"}</span></header>
        <dl className="grid gap-5 p-5 text-sm sm:grid-cols-2">
          {[
            ["Uptime", adminUptime(health.uptimeSeconds)],
            ["P95 latency", adminLatency(health.p95LatencyMicros)],
            ["Users", adminCount(health.users)],
            ["Repositories", adminCount(health.repositories)],
            ["Events", adminCount(health.events)],
            ["Stored data", adminBytes(health.storedBytes)],
            ["Database", health.database],
            ["Compatibility", compatibility],
          ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words font-semibold">{value}</dd></div>)}
        </dl>
        <p className="border-t border-border px-5 py-4 text-xs leading-6 text-muted-foreground">Request and error counters cover the current process lifetime. P95 uses the server&apos;s recent latency sample. Statistics and telemetry are collected by separate authorized RPC calls.</p>
      </section>
      <aside className="panel min-w-0 p-5">
        <p className="flex items-center gap-2 text-sm font-semibold"><Gauge size={17} className="text-primary" aria-hidden />Admin tools</p>
        <p className="mt-3 text-xs leading-6 text-muted-foreground">Instance administrator permission is checked for every management request. Token values, internal paths and maintenance details are omitted.</p>
        <a className="terminal-link mt-5 flex min-h-11 items-center justify-between border-t border-border pt-3" href="/admin/audit">Open audit log <ArrowRight size={14} aria-hidden /></a>
        <p className="mt-5 flex items-center gap-2 text-xs text-muted-foreground"><Database size={14} aria-hidden />Schema {health.schemaVersion}</p>
      </aside>
    </div>
  </>;
}
