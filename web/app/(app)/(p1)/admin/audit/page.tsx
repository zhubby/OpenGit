/**
 * [INPUT]: 数据源模式、管理员会话、真实动作审计与事件游标。
 * [OUTPUT]: 授权后的真实审计分页或独立 fixture 过滤预览。
 * [POS]: Admin 审计页面，每次远端请求在服务端复核权限和游标。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { AuditTable, AdminRoleSwitch } from "@/components/directory/admin-panels";
import { auditEvents } from "@/lib/directory";
import { notFound } from "next/navigation";
import { LiveAdminAudit } from "@/components/admin/audit";
import { readAdminAuditPage } from "@/lib/admin/server";
import { strictNonNegativeInt } from "@/lib/api/opengit";
import { webDataMode } from "@/lib/opengit/data-source";

export const metadata = { title: "Admin audit" };

export default async function AdminAuditPage({ searchParams }: { searchParams: Promise<{ after?: string | string[] }> }) {
  if (webDataMode() === "remote") {
    const { after } = await searchParams;
    const cursor = typeof after === "undefined" ? "0" : typeof after === "string" ? strictNonNegativeInt(after) : null;
    if (cursor === null) notFound();
    return <LiveAdminAudit audit={await readAdminAuditPage(cursor)} after={cursor} />;
  }
  return <>
    <Link href="/admin/health" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />Control plane health</Link>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />ADMIN / SECURITY</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Audit log</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Review access decisions and policy changes without exposing credentials or internal event detail.</p></div><span className="border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]">CURSOR · a-1842</span></div>
    <div className="mb-6"><AdminRoleSwitch /></div>
    <AuditTable events={auditEvents} />
  </>;
}
