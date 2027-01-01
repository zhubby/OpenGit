/**
 * [INPUT]: 管理员健康快照与脱敏审计事件样例。
 * [OUTPUT]: 当前语言的管理视角、订阅和传输合计、格式化指标与审计过滤和分页。
 * [POS]: P1 管理预览，真实权限由独立 Admin BFF 校验。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Activity, Check, ChevronLeft, ChevronRight, CircleAlert, Database, Gauge, KeyRound, Server, ShieldCheck } from "lucide-react";
import type { AuditEvent, HealthSnapshot } from "@/lib/directory";
import { DisplayTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";

export function AdminMetricStrip({ snapshot }: { snapshot: HealthSnapshot }) {
  const t = useTranslations("directory");
  const locale = useLocale();
  const metrics = [
    [t("requests"), snapshot.requests.toLocaleString(locale), t("all_time"), Activity],
    [t("errors"), snapshot.errors.toLocaleString(locale), t("projection"), CircleAlert],
    [t("active_streams"), snapshot.activeStreams.toLocaleString(locale), t("stream_capacity"), Gauge],
    [t("free_storage"), snapshot.freeStorage, t("available"), Database],
  ] as const;
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{metrics.map(([label, value, hint, Icon]) => <div key={label} className="panel p-4"><div className="flex items-center justify-between text-xs text-muted-foreground"><span>{label}</span><Icon size={16} className="text-primary" aria-hidden /></div><p className="mt-3 font-pixel text-2xl text-foreground">{value}</p><p className="mt-1 text-xs text-muted-foreground">{hint}</p></div>)}</div>;
}

export function AdminRoleSwitch({ role: controlledRole, onRoleChange }: { role?: "admin" | "member"; onRoleChange?: (role: "admin" | "member") => void } = {}) {
  const t = useTranslations("directory");
  const [role, setRole] = useState<"admin" | "member">("admin");
  const activeRole = controlledRole ?? role;
  const selectRole = (nextRole: "admin" | "member") => {
    if (controlledRole === undefined) setRole(nextRole);
    onRoleChange?.(nextRole);
  };
  return <div className="panel flex flex-wrap items-center justify-between gap-3 p-4" aria-label={t("admin_demo_role")}>
    <div><p className="text-xs uppercase tracking-widest text-primary">{t("auth_gate_demo")}</p><p className="mt-2 text-xs text-muted-foreground">{t("preview_admin_boundary")}</p></div>
    <div className="flex gap-1" role="group" aria-label={t("admin_role_preview")}>
      <Button size="sm" variant={activeRole === "admin" ? "default" : "ghost"} aria-pressed={activeRole === "admin"} onClick={() => selectRole("admin")}><ShieldCheck aria-hidden />{t("admin_role")}</Button>
      <Button size="sm" variant={activeRole === "member" ? "default" : "ghost"} aria-pressed={activeRole === "member"} onClick={() => selectRole("member")}><KeyRound aria-hidden />{t("member_role")}</Button>
    </div><p role="status" className="w-full text-xs text-muted-foreground">{t(activeRole === "admin" ? "admin_available" : "admin_denied")}</p>
  </div>;
}

export function AuditTable({ events }: { events: AuditEvent[] }) {
  const t = useTranslations("directory");
  const [category, setCategory] = useState("all");
  const [page, setPage] = useState(0);
  const pageSize = 4;
  const filtered = useMemo(() => events.filter((event) => category === "all" || event.category === category), [events, category]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const rows = filtered.slice(page * pageSize, (page + 1) * pageSize);
  function chooseCategory(value: string) { setCategory(value); setPage(0); }
  return <section className="panel" aria-label={t("audit_events")}>
    <header className="panel-heading"><h2 className="section-label"><ShieldCheck aria-hidden />{t("audit_events")} <span className="text-[var(--amber)]">{filtered.length}</span></h2>
      <select aria-label={t("filter_audit_category")} value={category} onChange={(event) => chooseCategory(event.target.value)} className="panel px-2 py-1 text-xs">
        <option value="all">{t("all_categories")}</option>{["identity", "repository", "policy", "system"].map(value => <option key={value} value={value}>{t("category_" + value)}</option>)}
      </select>
    </header>
    <p className="border-b border-border px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">{t("audit_description")}</p>
    <div className="divide-y divide-border">{rows.map((event) => <article key={event.id} className="grid gap-2 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_130px_90px] sm:items-center sm:px-5">
      <div className="min-w-0"><p className="flex flex-wrap items-center gap-2 text-sm font-semibold"><span className={event.outcome === "allowed" ? "text-primary" : "text-[var(--red)]"}>{event.action}</span>{event.outcome === "allowed" ? <Check size={14} aria-label={t("allowed")} /> : <CircleAlert size={14} aria-label={t("denied")} />}</p><p className="mt-1 break-words text-xs text-muted-foreground">{event.actor} · {event.resource}</p></div>
      <span className="text-xs text-muted-foreground">{t("category_value_" + event.category)}</span><span className="text-xs text-muted-foreground sm:text-right"><DisplayTime value={event.created} /></span>
    </article>)}{!rows.length && <p className="p-6 text-sm text-muted-foreground">{t("no_audit_events")}</p>}</div>
    <footer className="flex items-center justify-between border-t border-border px-4 py-3 sm:px-5"><span className="text-xs text-muted-foreground">{t("page_count", {page: page + 1, pages})}</span><div className="flex gap-1"><Button size="icon" variant="ghost" aria-label={t("previous_audit_page")} disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}><ChevronLeft aria-hidden /></Button><Button size="icon" variant="ghost" aria-label={t("next_audit_page")} disabled={page >= pages - 1} onClick={() => setPage(Math.min(pages - 1, page + 1))}><ChevronRight aria-hidden /></Button></div></footer>
  </section>;
}

export function HealthStatus({ snapshot }: { snapshot: HealthSnapshot }) {
  const t = useTranslations("directory");
  return <div className="panel flex flex-wrap items-center gap-3 p-4"><span className="grid size-9 place-items-center border border-primary text-primary"><Server size={17} aria-hidden /></span><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{t("control_plane_ready")}</p><p className="mt-1 text-xs text-muted-foreground">{t("version_sampled", {version: snapshot.version})} <DisplayTime value={snapshot.sampledAt} /></p></div><span className="flex items-center gap-2 border border-primary px-2 py-1 text-xs text-primary"><span className="size-1.5 bg-primary" aria-hidden />{t("ready")}</span></div>;
}
