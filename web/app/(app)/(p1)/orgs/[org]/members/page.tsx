/**
 * [INPUT]: 组织名称、当前会话和真实成员及团队继承关系。
 * [OUTPUT]: 双语成员、团队和默认角色管理，演示模式保留只读原型。
 * [POS]: 组织权限页面，非成员与未知组织返回 404。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowLeft, Building2 } from "lucide-react";
import { notFound } from "next/navigation";
import { LiveOrganization } from "@/components/access/organization-detail";
import { webDataMode } from "@/lib/opengit/data-source";
import { accessPage } from "@/lib/access/server";
import { organization as remoteOrganization } from "@/lib/access/data";
import { MemberDirectory } from "@/components/directory/member-directory";
import { getMembers, getOrganization, getTeams } from "@/lib/directory";

export async function generateMetadata({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const t = await getTranslations("directory");
  return { title: t("members_title", {org}) };
}

export default async function OrganizationMembersPage({ params }: { params: Promise<{ org: string }> }) {
  const t = await getTranslations("directory");
  const { org } = await params;
  if (webDataMode() === "remote") {
    const detail = await accessPage(token => remoteOrganization(token, org));
    return <><div className="flex flex-wrap items-center justify-between gap-3"><Link href="/orgs" className="terminal-link">{t("all_organizations")}</Link><Link href={`/orgs/${encodeURIComponent(org)}/settings`} className="terminal-link">{t("settings")}</Link></div><div className="my-5"><h1 className="break-all text-2xl font-semibold">{org}</h1><p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">{detail.organization.description}</p></div><LiveOrganization detail={detail} /></>;
  }
  const organization = getOrganization(org);
  const members = getMembers(org);
  const teams = getTeams(org);
  if (!organization || !members || !teams) notFound();
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3"><Link href="/orgs" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_organizations")}</Link><Link href={`/orgs/${encodeURIComponent(org)}/settings`} className="terminal-link">{t("settings")}</Link></div>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><Building2 size={15} aria-hidden />{t("organization")} / {organization.name.toUpperCase()}</p><h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("members")}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{organization.description}</p></div><span className="border border-primary px-2 py-1 text-xs text-primary">{t("default_role_badge", {role: t(organization.defaultRole === 1 ? "role_read" : "role_triage")})}</span></div>
    <MemberDirectory members={members} teams={teams} defaultRole={organization.defaultRole} />
  </>;
}
