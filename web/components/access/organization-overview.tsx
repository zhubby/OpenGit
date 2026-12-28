/**
 * [INPUT]: 所有者、当前账号可见仓库和可选的组织成员信息。
 * [OUTPUT]: 组织工作区头部、仓库列表、成员摘要和成员与设置标签入口。
 * [POS]: 组织主页展示层，仓库行复用全局仓库导航，成员管理和设置使用组织标签。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { ownerHref } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowRight, Building2, FolderGit2, Settings2, ShieldCheck, UsersRound } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { RepoRow } from "@/components/app-shell";
import type { Organization } from "@/lib/access/contracts";
import { Avatar } from "@/components/pixels";

type OrganizationMember = {
  login: string;
  display?: string;
  role: string;
  team?: string;
  teams?: string[];
};

function memberRoleKey(role: string) {
  return role === "owner" || role === "member" ? role : ({ "1": "read", "2": "triage", "3": "write", "4": "maintain", "5": "admin" }[role] ?? "none");
}

function memberTeams(member: OrganizationMember) {
  return member.teams ?? (member.team ? [member.team] : []);
}

export function OwnerRepositories({ repositories, label }: { repositories: Repo[]; label?: string }) {
  const t = useTranslations("directory");
  const common = useTranslations("common");
  return <section className="panel org-repositories-panel overflow-hidden" aria-label={label ?? common("repositories")}>
    <header className="panel-heading org-overview-panel-heading">
      <h2 className="section-label"><FolderGit2 size={16} aria-hidden />{common("repositories")}</h2>
      <span className="org-overview-panel-count">{t("repository_count", { count: repositories.length })}</span>
    </header>
    {repositories.map(repo => <RepoRow key={`${repo.owner}/${repo.name}`} repo={repo} />)}
    {!repositories.length && <p className="p-5 text-sm text-muted-foreground">{t("no_organization_repositories")}</p>}
  </section>;
}

export function OrganizationOverview({ organization, repositories, members }: { organization: Organization; repositories: Repo[]; members: OrganizationMember[] }) {
  const t = useTranslations("directory");
  const people = members.filter(member => !member.team);
  const teamCount = new Set(members.flatMap(memberTeams)).size;
  const membersHref = ownerHref(organization.name, "members");
  const settingsHref = ownerHref(organization.name, "settings");
  return <div className="org-overview">
    <section className="panel org-overview-hero" aria-label={t("organization_details")}>
      <div className="org-overview-hero-main">
        <span className="org-overview-avatar" aria-hidden="true"><Avatar name={organization.name} seed={organization.avatarSeed} resolve={false} /></span>
        <div className="min-w-0">
          <p className="org-overview-kicker"><Building2 size={14} aria-hidden />{t("organization_overview_kicker")}</p>
          <h1 className="org-overview-title">{organization.name}</h1>
          <p className="org-overview-description">{organization.description || t("no_organization_description")}</p>
        </div>
      </div>
      <div className="org-overview-actions">
        <Link href={membersHref} className="org-overview-action org-overview-action--primary"><UsersRound size={15} aria-hidden />{t("members")}</Link>
        <Link href={settingsHref} className="org-overview-action"><Settings2 size={15} aria-hidden />{t("settings")}</Link>
      </div>
      <div className="org-overview-metrics" aria-label={t("organization_summary")}>
        <div><strong>{people.length}</strong><span>{t("members")}</span></div>
        <div><strong>{repositories.length}</strong><span>{t("repositories")}</span></div>
        <div><strong>{teamCount}</strong><span>{t("teams")}</span></div>
      </div>
    </section>

    <nav className="org-overview-tabs" aria-label={t("organization_overview_navigation")}>
      <span className="is-active">{t("organization_overview")}</span>
      <Link href={membersHref}>{t("members")}</Link>
      <Link href={settingsHref}>{t("settings")}</Link>
    </nav>

    <div className="org-overview-body">
      <OwnerRepositories repositories={repositories} label={t("organization_repositories")} />
      <aside className="org-overview-sidebar">
        <section className="panel org-people-panel" aria-label={t("organization_members")}>
          <header className="panel-heading org-overview-panel-heading">
            <h2 className="section-label"><UsersRound size={16} aria-hidden />{t("members")}</h2>
            <span className="org-overview-panel-count">{t("member_count", { count: people.length })}</span>
          </header>
          <div className="org-people-list">
            {people.slice(0, 6).map(member => {
              const teams = memberTeams(member);
              return <div key={member.login} className="org-person-row">
                <Avatar name={member.login} />
                <div className="min-w-0">
                  <p className="org-person-name">{member.display || member.login}</p>
                  <p className="org-person-meta">@{member.login} <span aria-hidden>·</span> {t("role_" + memberRoleKey(member.role))}</p>
                  {teams.length > 0 && <div className="org-person-teams">{teams.slice(0, 2).map(team => <span key={team}>{team}</span>)}{teams.length > 2 && <span>+{teams.length - 2}</span>}</div>}
                </div>
              </div>;
            })}
          </div>
          {!people.length && <p className="p-5 text-sm text-muted-foreground">{t("no_members_match_this_filter")}</p>}
          <Link href={membersHref} className="org-overview-more-link"><span>{t("members")}</span><ArrowRight size={14} aria-hidden /></Link>
        </section>

        <section className="panel org-access-panel" aria-label={t("organization_access_model")}>
          <header className="panel-heading org-overview-panel-heading">
            <h2 className="section-label"><ShieldCheck size={16} aria-hidden />{t("organization_access_model")}</h2>
            <span className="org-access-state"><i aria-hidden />{t("directory_status")}</span>
          </header>
          <div className="org-access-content">
            <p>{t("organization_members_and_policy")}</p>
            <p className="org-access-detail">{t("organization_access_model_detail")}</p>
            <Link href={settingsHref} className="terminal-link inline-flex items-center gap-2">{t("manage_organization")}<ArrowRight size={14} aria-hidden /></Link>
          </div>
        </section>
      </aside>
    </div>
  </div>;
}
