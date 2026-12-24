/**
 * [INPUT]: 组织名称、当前组织权限和组织设置表单。
 * [OUTPUT]: 组织成员管理入口、邮件通知设置和设置页导航。
 * [POS]: 组织级设置页面，写入权限仍由组织 API 最终校验。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { Bell, UsersRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";

export function OrganizationSettings({ org, canManage, initialEmailEnabled = false, readOnly = false }: { org: string; canManage: boolean; initialEmailEnabled?: boolean; readOnly?: boolean }) {
  const t = useTranslations("directory");
  const encoded = encodeURIComponent(org);
  const [emailEnabled, setEmailEnabled] = useState(initialEmailEnabled);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);
  async function update(next: boolean) {
    if (readOnly || !canManage || pending) return;
    setPending(true); setFeedback(""); setFailed(false); setEmailEnabled(next);
    try {
      const result = await browserWrite<{ emailEnabled: boolean }>(`/api/orgs/${encoded}/notifications`, "PATCH", { emailEnabled: next });
      setEmailEnabled(result.emailEnabled);
      setFeedback(t("organization_notifications_saved"));
    } catch (error) {
      setEmailEnabled(!next);
      setFailed(true);
      setFeedback(t(error instanceof WriteFailure && error.kind === "forbidden" ? "access_forbidden" : "organization_notifications_failed"));
    } finally { setPending(false); }
  }
  return <div className="grid gap-5">
    <nav aria-label={t("organization_settings_navigation")} className="panel flex flex-wrap gap-1 p-1.5">
      <Link href={`/orgs/${encoded}/settings`} aria-current="page" className="inline-flex min-h-10 items-center gap-2 border-l-2 border-primary bg-muted px-3 py-2 text-sm text-primary"><Bell size={16} aria-hidden />{t("organization_notifications")}</Link>
      <Link href={`/orgs/${encoded}/members`} className="inline-flex min-h-10 items-center gap-2 border-l-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"><UsersRound size={16} aria-hidden />{t("members")}</Link>
    </nav>
    <section className="panel" aria-label={t("organization_notifications")}>
      <header className="panel-heading"><h2 className="section-label"><Bell aria-hidden />{t("organization_notifications")}</h2></header>
      <div className="grid gap-4 p-5">
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{t("organization_notifications_description")}</p>
        <label className="flex items-start gap-3 border border-border p-4 text-sm">
          <input type="checkbox" checked={emailEnabled} disabled={readOnly || !canManage || pending} onChange={event => void update(event.target.checked)} className="mt-1" />
          <span><span className="block font-semibold">{t("organization_email_notifications")}</span><span className="mt-1 block text-xs leading-5 text-muted-foreground">{t("organization_email_notifications_description")}</span></span>
        </label>
        {readOnly && <p className="text-xs text-muted-foreground">{t("full_session_read_only_demo")}</p>}
        {!readOnly && !canManage && <p className="text-xs text-muted-foreground">{t("organization_owner_required")}</p>}
        {canManage && <p role={failed ? "alert" : "status"} className={`text-xs ${failed ? "text-destructive" : "text-primary"}`}>{pending ? t("saving") : feedback || t("organization_notifications_ready")}</p>}
      </div>
    </section>
  </div>;
}
