/**
 * [INPUT]: 组织名称、当前组织权限和组织设置表单。
 * [OUTPUT]: 组织资料与邮件通知设置，以及进入成员标签的导航。
 * [POS]: 组织级设置页面，写入权限仍由组织 API 最终校验。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { ownerHref } from "@/lib/resource-routes";
import Link from "next/link";
import { Bell, Building2, Shuffle, UsersRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Avatar } from "@/components/pixels";
import { Button } from "@/components/ui/button";

function randomSeed() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function OrganizationSettings({ org, canManage, initialDescription = "", initialAvatarSeed = "", initialEmailEnabled = false, readOnly = false }: { org: string; canManage: boolean; initialDescription?: string; initialAvatarSeed?: string; initialEmailEnabled?: boolean; readOnly?: boolean }) {
  const t = useTranslations("directory");
  const encoded = encodeURIComponent(org);
  const [description, setDescription] = useState(initialDescription);
  const [avatarSeed, setAvatarSeed] = useState(initialAvatarSeed);
  const [detailsPending, setDetailsPending] = useState(false);
  const [detailsFeedback, setDetailsFeedback] = useState("");
  const [detailsFailed, setDetailsFailed] = useState(false);
  const [emailEnabled, setEmailEnabled] = useState(initialEmailEnabled);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);
  async function saveDetails() {
    if (readOnly || !canManage || detailsPending || !avatarSeed) return;
    setDetailsPending(true); setDetailsFeedback(""); setDetailsFailed(false);
    try {
      const result = await browserWrite<{ organization?: { description?: string; avatarSeed?: string } }>(`/api/orgs/${encoded}`, "PATCH", { description, avatarSeed });
      setDescription(result.organization?.description ?? description);
      setAvatarSeed(result.organization?.avatarSeed ?? avatarSeed);
      setDetailsFeedback(t("organization_details_saved"));
    } catch (error) {
      setDetailsFailed(true);
      setDetailsFeedback(t(error instanceof WriteFailure && error.kind === "forbidden" ? "access_forbidden" : "organization_details_failed"));
    } finally { setDetailsPending(false); }
  }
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
  return <div className="grid w-full items-start gap-6 md:grid-cols-[15rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-10">
    <aside className="panel">
      <div className="relative isolate flex min-w-0 items-center gap-3 p-4 md:block md:px-5 md:pb-5 md:pt-10">
        <div aria-hidden className="absolute inset-x-0 top-0 -z-10 hidden h-20 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-[position:78%_center] md:block" />
        <div className="w-fit shrink-0 border-4 border-card bg-card p-2 [&_svg]:size-12 md:mb-3"><Avatar name={org} seed={avatarSeed} resolve={false} /></div>
        <div className="min-w-0 [overflow-wrap:anywhere]"><p className="text-lg font-semibold leading-tight">{org}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{t("organization_settings")}</p></div>
      </div>
      <nav aria-label={t("organization_settings_navigation")} className="grid gap-1 border-t border-border p-2">
        <a href="#organization-details" aria-current="page" className="group flex min-h-11 min-w-0 items-center gap-3 border-l-2 border-primary bg-muted px-3 py-2 text-[13px] text-primary"><Building2 size={16} aria-hidden />{t("organization_details")}</a>
        <a href="#organization-notifications" className="group flex min-h-11 min-w-0 items-center gap-3 border-l-2 border-transparent px-3 py-2 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground"><Bell size={16} aria-hidden />{t("organization_notifications")}</a>
        <Link href={ownerHref(org, "members")} className="group flex min-h-11 min-w-0 items-center gap-3 border-l-2 border-transparent px-3 py-2 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground"><UsersRound size={16} aria-hidden />{t("members")}</Link>
      </nav>
    </aside>
    <div className="min-w-0 space-y-5">
    <section id="organization-details" className="panel" aria-label={t("organization_details")}>
      <header className="panel-heading"><h2 className="section-label"><Building2 aria-hidden />{t("organization_details")}</h2></header>
      <div className="grid gap-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-4 border border-border p-4">
          <div role="img" aria-label={t("organization_avatar")} className="grid size-20 shrink-0 place-items-center border border-border bg-card p-2 [&_svg]:size-16"><Avatar name={org} seed={avatarSeed} resolve={false} /></div>
          <div className="min-w-0 flex-1 space-y-2"><p className="font-semibold">{t("organization_avatar")}</p><p className="text-xs leading-5 text-muted-foreground">{t("organization_avatar_help")}</p><Button className="w-full max-w-full sm:w-auto" type="button" variant="outline" disabled={readOnly || !canManage || detailsPending} onClick={() => setAvatarSeed(randomSeed())}><Shuffle aria-hidden />{t("organization_randomize_avatar")}</Button></div>
        </div>
        <label className="grid gap-2 text-xs text-muted-foreground">{t("description")}<textarea rows={4} maxLength={4096} disabled={readOnly || !canManage || detailsPending} value={description} onChange={event => setDescription(event.target.value)} className="w-full min-w-0 border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none" /></label>
        {!readOnly && !canManage && <p className="text-xs text-muted-foreground">{t("organization_owner_required")}</p>}
        {canManage && <div className="flex flex-wrap items-center justify-between gap-3"><p role={detailsFailed ? "alert" : (detailsPending || detailsFeedback ? "status" : undefined)} className={`text-xs ${detailsFailed ? "text-destructive" : "text-primary"}`}>{detailsPending ? t("saving") : detailsFeedback || t("organization_details_ready")}</p><Button type="button" disabled={detailsPending || readOnly} onClick={() => void saveDetails()}>{detailsPending ? t("saving") : t("save_changes")}</Button></div>}
      </div>
    </section>
    <section id="organization-notifications" className="panel" aria-label={t("organization_notifications")}>
      <header className="panel-heading"><h2 className="section-label"><Bell aria-hidden />{t("organization_notifications")}</h2></header>
      <div className="grid gap-4 p-5">
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">{t("organization_notifications_description")}</p>
        <label className="flex items-start gap-3 border border-border p-4 text-sm">
          <input type="checkbox" checked={emailEnabled} disabled={readOnly || !canManage || pending} onChange={event => void update(event.target.checked)} className="mt-1" />
          <span><span className="block font-semibold">{t("organization_email_notifications")}</span><span className="mt-1 block text-xs leading-5 text-muted-foreground">{t("organization_email_notifications_description")}</span></span>
        </label>
        {readOnly && <p className="text-xs text-muted-foreground">{t("full_session_read_only_demo")}</p>}
        {!readOnly && !canManage && <p className="text-xs text-muted-foreground">{t("organization_owner_required")}</p>}
        {canManage && <p role={failed ? "alert" : (pending || feedback ? "status" : undefined)} className={`text-xs ${failed ? "text-destructive" : "text-primary"}`}>{pending ? t("saving") : feedback || t("organization_notifications_ready")}</p>}
      </div>
    </section>
    </div>
  </div>;
}
