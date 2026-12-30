/**
 * [INPUT]: 当前组织、已授权的设置分区、管理权限和该分区的数据。
 * [OUTPUT]: 详情、通知和成员共用的设置导航与标题，组织图标预览、保留原图标的简介编辑和独立通知表单。
 * [POS]: 组织设置框架，服务端只传入当前分区，写入权限仍由组织 API 最终校验。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import Link from "next/link";
import { ArrowLeft, Bell, Building2, ChevronRight, Mail, Shuffle, UsersRound, Network } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { Organization } from "@/lib/access/contracts";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { organizationTabs, ownerHref, type OrganizationTab } from "@/lib/resource-routes";
import { OrganizationIcon } from "@/components/organization-icon";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";

const sections = {
  settings: { label: "organization_details", title: "settings", icon: Building2 },
  notifications: { label: "organization_notifications", title: "organization_notifications", icon: Bell },
  members: { label: "members", title: "members", icon: UsersRound },
  teams: { label: "teams", title: "teams", icon: Network },
} as const;

type Permissions = { canManage: boolean; readOnly?: boolean };

export function OrganizationSettings({ organization, active, canManage, readOnly, initialEmailEnabled, children }: Permissions & {
  organization: Organization;
  active: OrganizationTab;
  initialEmailEnabled?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations("directory");
  const org = organization.name;
  const [avatarSeed, setAvatarSeed] = useState(organization.avatarSeed ?? "");
  return <>
    <Link href={ownerHref(org)} className="terminal-link mb-5 inline-flex items-center gap-2">
      <ArrowLeft size={14} aria-hidden />{t("organization_overview")}
    </Link>
    <div className="grid w-full min-w-0 grid-cols-1 items-start gap-6 md:grid-cols-[15rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-10">
      <aside className="panel">
        <div className="relative isolate flex min-w-0 items-center gap-3 p-4 md:block md:px-5 md:pb-5 md:pt-12">
          <div aria-hidden className="absolute inset-x-0 top-0 -z-10 hidden h-20 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-[position:78%_center] md:block" />
          <div className="w-fit shrink-0 border-4 border-card bg-card [&_svg]:size-10 md:mb-3 md:[&_svg]:size-12">
            <OrganizationIcon name={org} seed={avatarSeed} />
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="text-lg font-semibold leading-tight">{org}</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("organization_settings")}</p>
          </div>
        </div>
        <nav aria-label={t("organization_settings_navigation")} className="grid grid-cols-3 gap-1 border-t border-border p-1.5 md:grid-cols-1 md:p-2">
          {organizationTabs.map(tab => {
            const { label, icon: Icon } = sections[tab];
            return <Link key={tab} href={ownerHref(org, tab)} aria-current={active === tab ? "page" : undefined} prefetch={false}
              className="flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 border-b-2 border-transparent px-1 py-2 text-center text-xs leading-4 text-muted-foreground transition-colors [overflow-wrap:anywhere] hover:bg-muted hover:text-foreground aria-[current]:border-primary aria-[current]:bg-muted aria-[current]:text-primary sm:flex-row sm:gap-2 md:justify-start md:gap-3 md:border-b-0 md:border-l-2 md:px-3 md:text-left md:text-[13px]">
              <Icon size={16} className="shrink-0" aria-hidden />{t(label)}
              {active === tab && <ChevronRight size={15} className="ml-auto hidden shrink-0 md:block" aria-hidden />}
            </Link>;
          })}
        </nav>
      </aside>
      <div className="min-w-0 space-y-5">
        <h1 className="font-pixel text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{t(sections[active].title)}</h1>
        {active === "settings" && <OrganizationDetails organization={organization} canManage={canManage} readOnly={readOnly}
          avatarSeed={avatarSeed} onAvatarChange={setAvatarSeed} />}
        {active === "notifications" && <OrganizationNotifications org={org} canManage={canManage} readOnly={readOnly}
          initialEmailEnabled={initialEmailEnabled === true} />}
        {(active === "members" || active === "teams") && children}
      </div>
    </div>
  </>;
}

function randomSeed() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function OrganizationDetails({ organization, canManage, readOnly, avatarSeed, onAvatarChange }: Permissions & {
  organization: Organization;
  avatarSeed: string;
  onAvatarChange: (seed: string) => void;
}) {
  const t = useTranslations("directory");
  const router = useRouter();
  const [description, setDescription] = useState(organization.description);
  const [newName, setNewName] = useState(organization.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const disabled = readOnly || !canManage || pending;

  async function saveDetails() {
    if (disabled) return;
    setPending(true);
    setError("");
    try {
      const result = await browserWrite<{ organization: Organization }>(
        `/api/orgs/${encodeURIComponent(organization.name)}`, "PATCH",
        { description, avatarSeed: avatarSeed === organization.avatarSeed ? "" : avatarSeed },
      );
      setDescription(result.organization.description);
      onAvatarChange(result.organization.avatarSeed ?? avatarSeed);
      notify.success(t("organization_details_saved"));
      router.refresh();
    } catch (cause) {
      setError(t(cause instanceof WriteFailure && cause.kind === "forbidden" ? "access_forbidden" : "organization_details_failed"));
    } finally { setPending(false); }
  }

  async function rename() {
    if (disabled || newName === organization.name || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(newName)) return;
    setPending(true); setError("");
    try { await browserWrite(`/api/orgs/${encodeURIComponent(organization.name)}`, "POST", { action: "rename", name: newName }); notify.success("Organization renamed."); router.push(`/${encodeURIComponent(newName)}`); }
    catch { setError("Unable to rename organization."); setPending(false); }
  }
  async function remove() {
    if (disabled || !window.confirm(`Delete organization ${organization.name}? This cannot be undone.`)) return;
    setPending(true); setError("");
    try { await browserWrite(`/api/orgs/${encodeURIComponent(organization.name)}`, "DELETE", {}); router.push("/organizations"); }
    catch { setError("Unable to delete organization."); setPending(false); }
  }

  return <section className="panel" aria-label={t("organization_details")}>
    <header className="panel-heading"><h2 className="section-label"><Building2 aria-hidden />{t("organization_details")}</h2></header>
    <div className="grid min-w-0 grid-cols-1 gap-5 p-4 sm:p-6">
      <div className="flex flex-col items-start gap-4 border border-border p-4 sm:flex-row sm:items-center">
        <div role="img" aria-label={t("organization_avatar")} className="grid size-20 shrink-0 place-items-center border border-border bg-card [&_svg]:size-16">
          <OrganizationIcon name={organization.name} seed={avatarSeed} />
        </div>
        <div className="min-w-0 space-y-2">
          <p className="font-semibold">{t("organization_avatar")}</p>
          <p className="text-xs leading-5 text-muted-foreground">{t("organization_avatar_help")}</p>
          <Button className="h-auto min-h-10 max-w-full whitespace-normal py-2" type="button" variant="outline" disabled={disabled}
            onClick={() => onAvatarChange(randomSeed())}><Shuffle aria-hidden />{t("organization_randomize_avatar")}</Button>
        </div>
      </div>
      <label className="grid min-w-0 gap-2 text-xs text-muted-foreground">{t("description")}
        <textarea rows={4} maxLength={4096} disabled={disabled} value={description} onChange={event => setDescription(event.target.value)}
          className="w-full min-w-0 border border-border bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none" />
      </label>
      <div className="grid gap-2 border-t border-border pt-4"><label className="grid gap-2 text-xs text-muted-foreground">Organization name<input value={newName} onChange={event => setNewName(event.target.value)} disabled={disabled} className="min-h-11 border border-border bg-background px-3 text-sm" /></label><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={disabled || newName === organization.name} onClick={() => void rename()}>Rename</Button><Button type="button" variant="outline" disabled={disabled} onClick={() => void remove()}>Delete organization</Button></div></div>
      {readOnly ? <p className="text-xs text-muted-foreground">{t("full_session_read_only_demo")}</p>
        : !canManage && <p className="text-xs text-muted-foreground">{t("organization_settings_read_only")}</p>}
      {canManage && <div className="flex flex-wrap items-center justify-between gap-3">
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p>
          : <p className="text-xs text-muted-foreground">{t("organization_details_ready")}</p>}
        <Button type="button" disabled={disabled} onClick={() => void saveDetails()}>{pending ? t("saving") : t("save_changes")}</Button>
      </div>}
    </div>
  </section>;
}

function OrganizationNotifications({ org, canManage, readOnly, initialEmailEnabled }: Permissions & {
  org: string;
  initialEmailEnabled: boolean;
}) {
  const t = useTranslations("directory");
  const router = useRouter();
  const [emailEnabled, setEmailEnabled] = useState(initialEmailEnabled);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function update(next: boolean) {
    if (readOnly || !canManage || pending) return;
    setPending(true);
    setError("");
    setEmailEnabled(next);
    try {
      const result = await browserWrite<{ emailEnabled: boolean }>(`/api/orgs/${encodeURIComponent(org)}/notifications`, "PATCH", { emailEnabled: next });
      setEmailEnabled(result.emailEnabled);
      notify.success(t("organization_notifications_saved"));
      router.refresh();
    } catch (cause) {
      setEmailEnabled(!next);
      setError(t(cause instanceof WriteFailure && cause.kind === "forbidden" ? "access_forbidden" : "organization_notifications_failed"));
    } finally { setPending(false); }
  }
  return <section className="panel" aria-label={t("organization_notifications")}>
    <header className="panel-heading"><h2 className="section-label"><Mail aria-hidden />{t("organization_notification_channel")}</h2></header>
    <div className="grid gap-4 p-4 sm:p-6">
      <label className="flex items-start gap-3 border border-border p-4 text-sm">
        <input type="checkbox" checked={emailEnabled} disabled={readOnly || !canManage || pending} onChange={event => void update(event.target.checked)} className="mt-1" />
        <span><span className="block font-semibold">{t("organization_email_notifications")}</span>
          <span className="mt-1 block text-xs leading-5 text-muted-foreground">{t("organization_email_notifications_description")}</span></span>
      </label>
      {readOnly && <p className="text-xs text-muted-foreground">{t("full_session_read_only_demo")}</p>}
      {!readOnly && !canManage && <p className="text-xs text-muted-foreground">{t("organization_settings_read_only")}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {canManage && !error && <p role={pending ? "status" : undefined} className="text-xs text-muted-foreground">
        {pending ? t("saving") : t("organization_notifications_ready")}
      </p>}
    </div>
  </section>;
}
