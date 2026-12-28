/**
 * [INPUT]: 已校验的所有者名称、当前会话与组织成员和通知配置。
 * [OUTPUT]: 成员管理与组织设置标签，真实模式每次核实成员资格，样例模式保持只读。
 * [POS]: 所有者详情中的组织专用标签，个人、非成员与未知组织返回 404。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Building2 } from "lucide-react";
import { LiveOrganization } from "@/components/access/organization-detail";
import { OrganizationSettings } from "@/components/access/organization-settings";
import { MemberDirectory } from "@/components/directory/member-directory";
import { Avatar } from "@/components/pixels";
import { organization as remoteOrganization } from "@/lib/access/data";
import { accessPage } from "@/lib/access/server";
import { getMembers, getOrganization, getTeams, roleNames } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { ownerHref } from "@/lib/resource-routes";

async function readMembers(org: string) {
  if (webDataMode() === "remote") {
    const detail = await accessPage(token => remoteOrganization(token, org));
    const teams = new Set([
      ...detail.members.map(member => member.team),
      ...detail.parents.flatMap(edge => [edge.parent, edge.child]),
    ].filter(Boolean));
    return {
      organization: detail.organization,
      memberCount: detail.members.filter(member => !member.team).length,
      teamCount: teams.size,
      role: Number(detail.role),
      directory: <LiveOrganization detail={detail} />,
    };
  }

  const organization = getOrganization(org);
  const members = getMembers(org);
  const teams = getTeams(org);
  if (!organization || !members || !teams) notFound();
  return {
    organization,
    memberCount: members.length,
    teamCount: teams.length,
    repositoryCount: organization.repositoryCount,
    role: organization.defaultRole,
    directory: <MemberDirectory members={members} teams={teams} defaultRole={organization.defaultRole}
      repositoryCount={organization.repositoryCount} settingsHref={ownerHref(org, "settings")} />,
  };
}

export async function OrganizationMembers({ org }: { org: string }) {
  const t = await getTranslations("directory");
  const { organization, memberCount, teamCount, repositoryCount, role, directory } = await readMembers(org);
  const settings = ownerHref(org, "settings");
  const remote = webDataMode() === "remote";
  return <>
    <div className="org-members-breadcrumb">
      <Link href="/organizations" className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_organizations")}</Link>
      <span aria-hidden>/</span><Link href={ownerHref(org)} className="terminal-link">{organization.name}</Link>
      <span aria-hidden>/</span><span className="text-primary">{t("members")}</span>
      <Link href={settings} className="terminal-link org-members-settings-link">{t("settings")}</Link>
    </div>
    <header className="org-members-hero">
      <div>
        <p className="org-members-kicker"><Avatar name={organization.name} seed={organization.avatarSeed} resolve={false} />{t("organization")} · {organization.name.toUpperCase()}</p>
        <h1 className="font-pixel" aria-label={remote ? organization.name : undefined}>{t("members")}</h1>
        <p className="org-members-description">{organization.description}</p>
        <div className="org-members-stats">
          <span><strong>{memberCount}</strong>{t("members")}</span>
          <span><strong>{teamCount}</strong>{t("teams")}</span>
          {repositoryCount !== undefined && <span><strong>{repositoryCount}</strong>{t("repositories")}</span>}
        </div>
      </div>
      <div className="org-members-hero-actions">
        <div className="org-members-action-row">
          <Link href="/account/audit" className="org-members-secondary-action">{t("view_audit_log")}</Link>
          <span className="org-members-primary-action" aria-disabled="true">＋　{t("invite_member")}</span>
        </div>
        <div className="org-members-role-card"><span>{t("default_role_label")}</span><strong><i aria-hidden></i>{t("role_" + (roleNames[role] ?? "none"))}</strong></div>
      </div>
    </header>
    <nav className="org-members-tabs" aria-label={t("organization_members_navigation")}>
      <span className="is-active">{t("members")} <b>{memberCount}</b></span>
      <span>{t("teams")} <b>{teamCount}</b></span>
      <span>{t("default_role_label")}</span>
      <Link href={settings}>{t("settings")}</Link>
    </nav>
    {directory}
  </>;
}

async function readSettings(org: string) {
  if (webDataMode() === "remote") {
    const [detail, notification] = await accessPage(token => Promise.all([
      remoteOrganization(token, org),
      openGitClient().getOrgNotificationSettings(token, { name: org }),
    ]));
    return { organization: detail.organization, canManage: detail.canManage, emailEnabled: notification.emailEnabled === true };
  }

  const organization = getOrganization(org);
  if (!organization) notFound();
  return { organization, canManage: false, emailEnabled: false };
}

export async function OrganizationPreferences({ org }: { org: string }) {
  const t = await getTranslations("directory");
  const { organization, canManage, emailEnabled } = await readSettings(org);
  return <>
    <Link href={ownerHref(org)} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("organization_overview")}</Link>
    <div className="my-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><Building2 size={15} aria-hidden />{t("organization")} / {organization.name.toUpperCase()}</p>
        <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("settings")}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{organization.description}</p>
      </div>
    </div>
    <OrganizationSettings org={organization.name} canManage={canManage} initialDescription={organization.description}
      initialAvatarSeed={organization.avatarSeed} initialEmailEnabled={emailEnabled} readOnly={webDataMode() === "fixtures"} />
  </>;
}
