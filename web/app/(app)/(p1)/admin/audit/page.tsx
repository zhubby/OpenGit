/**
 * [INPUT]: 脱敏审计与访问日志演示事件。
 * [OUTPUT]: 可按类别分页的管理员审计表。
 * [POS]: P1 admin 审计页面，正式 BFF 通过管理员会话门禁。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { AuditTable, AdminRoleSwitch } from "@/components/directory/admin-panels";
import { auditEvents } from "@/lib/directory";

export const metadata = { title: "Admin audit" };

export default function AdminAuditPage() {
  return <>
    <Link href="/admin/health" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />Control plane health</Link>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />ADMIN / SECURITY</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">Audit log</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Review access decisions and policy changes without exposing credentials or internal event detail.</p></div><span className="border border-[var(--amber)] px-2 py-1 text-xs text-[var(--amber)]">CURSOR · a-1842</span></div>
    <div className="mb-6"><AdminRoleSwitch /></div>
    <AuditTable events={auditEvents} />
  </>;
}
