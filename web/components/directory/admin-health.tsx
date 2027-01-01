/**
 * [INPUT]: 脱敏健康快照和管理员角色演示状态。
 * [OUTPUT]: 含组织目录入口及订阅与传输总数的管理员健康面板或 403 访问提示。
 * [POS]: P1 admin 健康页面的客户端角色预览。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { Activity, ArrowRight, Gauge, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { AdminMetricStrip, AdminRoleSwitch, HealthStatus } from "@/components/directory/admin-panels";
import { AdminNavigation } from "@/components/admin/navigation";
import type { HealthSnapshot } from "@/lib/directory";

export function AdminHealthView({ snapshot }: { snapshot: HealthSnapshot }) {
  const t = useTranslations("directory");
  const [role, setRole] = useState<"admin" | "member">("admin");
  const isAdmin = role === "admin";
  return <>
    <AdminNavigation active="health" />
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />{t("admin_control_plane")}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("health")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{t("health_description")}</p></div><span className="border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]">{t("admin_session_demo")}</span></div>
    <div className="grid gap-4"><AdminRoleSwitch role={role} onRoleChange={setRole} />{isAdmin ? <HealthStatus snapshot={snapshot} /> : <section className="panel border-[var(--red)] p-5" aria-label={t("admin_access_required")}><p className="text-sm font-semibold text-[var(--red)]">{t("admin_access_required")}</p><p className="mt-2 text-xs leading-6 text-muted-foreground">{t("admin_access_description")}</p></section>}</div>
    {isAdmin && <><div className="my-6"><AdminMetricStrip snapshot={snapshot} /></div><div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]"><section className="panel" aria-label={t("control_plane_metrics")}><header className="panel-heading"><h2 className="section-label"><Activity aria-hidden />{t("runtime_telemetry")}</h2><span className="text-xs text-muted-foreground">{t("sampled")} · <DisplayTime value={snapshot.sampledAt} /></span></header><dl className="grid gap-4 p-5 text-sm sm:grid-cols-2"><div><dt className="text-xs text-muted-foreground">{t("uptime")}</dt><dd className="mt-1 font-semibold">{snapshot.uptime}</dd></div><div><dt className="text-xs text-muted-foreground">{t("p95_latency")}</dt><dd className="mt-1 font-semibold">{snapshot.p95}</dd></div><div><dt className="text-xs text-muted-foreground">{t("active_streams")}</dt><dd className="mt-1 font-semibold">{snapshot.activeStreams} <span className="font-normal text-muted-foreground">{t("stream_capacity")}</span></dd></div><div><dt className="text-xs text-muted-foreground">{t("compatibility")}</dt><dd className="mt-1 font-semibold text-primary">{t("protocol_ok")}</dd></div></dl></section><aside className="panel p-5"><p className="flex items-center gap-2 text-sm font-semibold"><Gauge size={17} className="text-primary" aria-hidden />{t("admin_tools")}</p><p className="mt-3 text-xs leading-6 text-muted-foreground">{t("admin_tools_description")}</p><div className="mt-5 grid gap-2"><Link className="terminal-link flex items-center justify-between border-t border-border pt-3" href="/account/audit">{t("open_audit_log")} <ArrowRight size={14} aria-hidden /></Link><Link className="terminal-link flex items-center justify-between border-t border-border pt-3" href="/organizations">{t("review_organizations")} <ArrowRight size={14} aria-hidden /></Link></div></aside></div></>}
  </>;
}
