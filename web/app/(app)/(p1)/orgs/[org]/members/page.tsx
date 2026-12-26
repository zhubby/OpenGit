/**
 * [INPUT]: 组织名称、当前会话和真实成员及团队继承关系。
 * [OUTPUT]: 组织概览、双语成员目录、团队和默认角色管理，演示模式保留只读原型。
 * [POS]: 组织权限页面，非成员与未知组织返回 404。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Avatar } from "@/components/pixels";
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
    const members = detail.members.filter(member => !member.team);
    const teamCount = new Set([...detail.members.map(member => member.team), ...detail.parents.flatMap(edge => [edge.parent, edge.child])].filter(Boolean)).size;
    const defaultRole = ["none", "read", "triage", "write", "maintain", "admin"][Number(detail.role)] ?? "none";
    return <>
      <div className="org-members-breadcrumb"><Link href="/orgs" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_organizations")}</Link><span aria-hidden>/</span><span>{detail.organization.name}</span><span aria-hidden>/</span><span className="text-primary">{t("members")}</span><Link href={`/orgs/${encodeURIComponent(org)}/settings`} className="terminal-link org-members-settings-link">{t("settings")}</Link></div>
      <header className="org-members-hero"><div><p className="org-members-kicker"><Avatar name={detail.organization.name} seed={detail.organization.avatarSeed} resolve={false} />{t("organization")} · {detail.organization.name.toUpperCase()}</p><h1 className="font-pixel" aria-label={detail.organization.name}>{t("members")}</h1><p className="org-members-description">{detail.organization.description}</p><div className="org-members-stats"><span><strong>{members.length}</strong>{t("members")}</span><span><strong>{teamCount}</strong>{t("teams")}</span></div></div><div className="org-members-hero-actions"><div className="org-members-action-row"><Link href="/account/audit" className="org-members-secondary-action">{t("view_audit_log")}</Link><span className="org-members-primary-action" aria-disabled="true">＋　{t("invite_member")}</span></div><div className="org-members-role-card"><span>{t("default_role_label")}</span><strong><i aria-hidden></i>{t("role_" + defaultRole)}</strong></div></div></header>
      <nav className="org-members-tabs" aria-label={t("organization_members_navigation")}><span className="is-active">{t("members")} <b>{members.length}</b></span><span>{t("teams")} <b>{teamCount}</b></span><span>{t("default_role_label")}</span><Link href={`/orgs/${encodeURIComponent(org)}/settings`}>{t("settings")}</Link></nav>
      <LiveOrganization detail={detail} />
    </>;
  }
  const organization = getOrganization(org);
  const members = getMembers(org);
  const teams = getTeams(org);
  if (!organization || !members || !teams) notFound();
  return <>
    <div className="org-members-breadcrumb"><Link href="/orgs" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_organizations")}</Link><span aria-hidden>/</span><span>{organization.name}</span><span aria-hidden>/</span><span className="text-primary">{t("members")}</span><Link href={`/orgs/${encodeURIComponent(org)}/settings`} className="terminal-link org-members-settings-link">{t("settings")}</Link></div>
    <header className="org-members-hero"><div><p className="org-members-kicker"><Avatar name={organization.name} />{t("organization")} · {organization.name.toUpperCase()}</p><h1 className="font-pixel">{t("members")}</h1><p className="org-members-description">{organization.description}</p><div className="org-members-stats"><span><strong>{members.length}</strong>{t("members")}</span><span><strong>{teams.length}</strong>{t("teams")}</span><span><strong>{organization.repositoryCount}</strong>{t("repositories")}</span></div></div><div className="org-members-hero-actions"><div className="org-members-action-row"><Link href="/account/audit" className="org-members-secondary-action">{t("view_audit_log")}</Link><span className="org-members-primary-action" aria-disabled="true">＋　{t("invite_member")}</span></div><div className="org-members-role-card"><span>{t("default_role_label")}</span><strong><i aria-hidden></i>{t("role_" + (organization.defaultRole === 1 ? "read" : "triage"))}</strong></div></div></header>
    <nav className="org-members-tabs" aria-label={t("organization_members_navigation")}><span className="is-active">{t("members")} <b>{members.length}</b></span><span>{t("teams")} <b>{teams.length}</b></span><span>{t("default_role_label")}</span><Link href={`/orgs/${encodeURIComponent(org)}/settings`}>{t("settings")}</Link></nav>
    <MemberDirectory members={members} teams={teams} defaultRole={organization.defaultRole} repositoryCount={organization.repositoryCount} settingsHref={`/orgs/${encodeURIComponent(org)}/settings`} />
  </>;
}
