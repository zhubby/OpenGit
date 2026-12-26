/**
 * [INPUT]: 组织路径、当前会话和组织可见性。
 * [OUTPUT]: 组织通知设置入口，并链接组织成员管理。
 * [POS]: 组织级设置页面，成员管理保持独立路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Building2 } from "lucide-react";
import { OrganizationSettings } from "@/components/access/organization-settings";
import { webDataMode } from "@/lib/opengit/data-source";
import { accessPage } from "@/lib/access/server";
import { organization as remoteOrganization } from "@/lib/access/data";
import { openGitClient } from "@/lib/opengit/grpc";
import { getOrganization } from "@/lib/directory";

export async function generateMetadata({ params }: { params: Promise<{ org: string }> }) {
  const t = await getTranslations("directory");
  return { title: t("organization_settings_title", { org: (await params).org }) };
}

export default async function OrganizationSettingsPage({ params }: { params: Promise<{ org: string }> }) {
  const t = await getTranslations("directory");
  const { org } = await params;
  if (webDataMode() === "remote") {
    const [detail, notification] = await accessPage(token => Promise.all([remoteOrganization(token, org), openGitClient().getOrgNotificationSettings(token, { name: org })]));
    return <><Link href={`/orgs/${encodeURIComponent(org)}`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("organization_overview")}</Link><div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><Building2 size={15} aria-hidden />{t("organization")} / {detail.organization.name.toUpperCase()}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("settings")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{detail.organization.description}</p></div></div><OrganizationSettings org={detail.organization.name} canManage={detail.canManage} initialDescription={detail.organization.description} initialAvatarSeed={detail.organization.avatarSeed} initialEmailEnabled={notification.emailEnabled === true} /></>;
  }
  const organization = getOrganization(org);
  if (!organization) notFound();
  return <><Link href={`/orgs/${encodeURIComponent(org)}`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("organization_overview")}</Link><div className="my-5"><p className="mb-2 text-xs tracking-widest text-primary">{t("organization")} / {organization.name.toUpperCase()}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("settings")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{organization.description}</p></div><OrganizationSettings org={organization.name} canManage={false} initialDescription={organization.description} initialAvatarSeed="" initialEmailEnabled readOnly /></>;
}
