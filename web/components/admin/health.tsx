/**
 * [INPUT]: 已经服务端授权和脱敏的真实健康统计与运行监控。
 * [OUTPUT]: 实际就绪状态、实例规模、订阅和传输合计、流量计数、磁盘、采样信息、整页刷新、并发配置及审计入口。
 * [POS]: 真实 Admin 健康页面，不含演示角色切换和样例指标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Activity, ArrowRight, Database, Gauge, RefreshCw, Server, ShieldCheck } from "lucide-react";
import type { AdminHealth } from "@/lib/admin/types";
import { adminBytes, adminCount, adminLatency, adminUptime } from "./format";
import { AdminNavigation } from "./navigation";

export function LiveAdminHealth({ health }: { health: AdminHealth }) {
  const t = useTranslations("admin");
  const locale = useLocale();
  const compatibility = health.compatible === null ? t("not_configured") : health.compatible ? t("compatible") : t("version_mismatch");
  const metrics = [
    [t("requests"), adminCount(health.requests, locale), t("since_process_start")],
    [t("errors"), adminCount(health.errors, locale), t("since_process_start")],
    [t("active_streams"), adminCount(health.activeStreams, locale), t("stream_capacity")],
    [t("free_storage"), adminBytes(health.freeBytes, locale), t("bytesAvailable", { count: adminCount(health.freeBytes, locale) })],
  ];
  return <>
    <AdminNavigation active="health" handbook />
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />{t("admin_control_plane")}</p>
        <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("health")}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{t("live_opengit_instance_statistics_and_runtime_telemetry_reload_to_collect_a_new_s")}</p>
      </div>
      <span className="border border-primary px-2 py-1 text-xs text-primary">{t("admin_session_live")}</span>
    </div>
    <section className="panel flex flex-wrap items-center gap-3 p-4" aria-label={t("control_plane_health")}>
      <span className="grid size-9 place-items-center border border-primary text-primary"><Server size={17} aria-hidden /></span>
      <div className="min-w-[160px] flex-1">
        <p className="text-sm font-semibold">{health.ready ? t("control_plane_ready") : t("control_plane_unavailable")}</p>
        <p className="mt-1 break-words text-xs text-muted-foreground">{t("versionSchema", { version: health.version, database: health.database, schema: health.schemaVersion })}</p>
      </div>
      <span role="status" className={`border px-2 py-1 text-xs ${health.ready ? "border-primary text-primary" : "border-[var(--red)] text-[var(--red)]"}`}>{health.ready ? t("ready") : t("unavailable")}</span>
      <form method="get" action="/admin/health">
        <button type="submit" aria-label={t("refresh_health_data")} className="terminal-link inline-flex min-h-11 items-center gap-2 text-xs">
          <RefreshCw size={14} aria-hidden />{t("refresh")}
        </button>
      </form>
    </section>
    <section aria-label={t("instance_metrics")} className="my-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {metrics.map(([label, value, hint]) => <div key={label} className="panel min-w-0 p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-3 break-words font-pixel text-2xl text-foreground">{value}</p><p className="mt-1 break-words text-xs text-muted-foreground">{hint}</p></div>)}
    </section>
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <section className="panel min-w-0" aria-label={t("runtime_telemetry")}>
        <header className="panel-heading flex-wrap gap-3"><h2 className="section-label"><Activity aria-hidden />{t("runtime_telemetry")}</h2><span className="break-words text-xs text-muted-foreground">{t("sampled", { time: health.sampledAt ?? t("not_provided_by_upstream") })}</span></header>
        <dl className="grid gap-5 p-5 text-sm sm:grid-cols-2">
          {[
            [t("uptime"), adminUptime(health.uptimeSeconds, locale)],
            [t("p95_latency"), adminLatency(health.p95LatencyMicros)],
            [t("users"), adminCount(health.users, locale)],
            [t("repositories"), adminCount(health.repositories, locale)],
            [t("events"), adminCount(health.events, locale)],
            [t("stored_data"), adminBytes(health.storedBytes, locale)],
            [t("database"), health.database],
            [t("compatibility"), compatibility],
          ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words font-semibold">{value}</dd></div>)}
        </dl>
        <p className="border-t border-border px-5 py-4 text-xs leading-6 text-muted-foreground">{t("request_and_error_counters_cover_the_current_process_lifetime_p95_uses_the_serve")}</p>
      </section>
      <aside className="panel min-w-0 p-5">
        <p className="flex items-center gap-2 text-sm font-semibold"><Gauge size={17} className="text-primary" aria-hidden />{t("admin_tools")}</p>
        <p className="mt-3 text-xs leading-6 text-muted-foreground">{t("instance_administrator_permission_is_checked_for_every_management_request_token_")}</p>
        <Link className="terminal-link mt-5 flex min-h-11 items-center justify-between border-t border-border pt-3" href="/admin/settings" prefetch={false}>{t("settings.link")} <ArrowRight size={14} aria-hidden /></Link>
        <Link className="terminal-link flex min-h-11 items-center justify-between" href="/account/audit" prefetch={false}>{t("open_audit_log")} <ArrowRight size={14} aria-hidden /></Link>
        <p className="mt-5 flex items-center gap-2 text-xs text-muted-foreground"><Database size={14} aria-hidden />{t("schema", { version: health.schemaVersion })}</p>
      </aside>
    </div>
  </>;
}
