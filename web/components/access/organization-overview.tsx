/**
 * [INPUT]: 所有者、当前账号可见仓库和可选的组织成员信息。
 * [OUTPUT]: 成员可见的组织项目和设置入口、像素建筑图标、仓库列表和只读的直接成员摘要。
 * [POS]: 组织概览复用全局仓库行，成员管理入口只放在组织设置中。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { ownerHref } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { FolderGit2, Settings2, UsersRound } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { RepoRow } from "@/components/app-shell";
import type { Organization } from "@/lib/access/contracts";
import { Avatar } from "@/components/pixels";
import { OrganizationIcon } from "@/components/organization-icon";
import { OwnerProjectsLink } from "@/components/projects/owner-projects-link";
import { Button } from "@/components/ui/button";

type OrganizationMember = {
  login: string;
  display?: string;
  role: string;
  team?: string;
};

function memberRoleKey(role: string) {
  return role === "owner" || role === "member" ? role : ({ "1": "read", "2": "triage", "3": "write", "4": "maintain", "5": "admin" }[role] ?? "none");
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
  return <div className="org-overview">
    <section className="panel org-overview-hero" aria-label={t("organization_details")}>
      <span className="org-overview-avatar" aria-hidden><OrganizationIcon name={organization.name} seed={organization.avatarSeed} /></span>
      <div className="org-overview-identity">
        <h1 className="org-overview-title">{organization.name}</h1>
        {organization.description.trim() && <p className="org-overview-description">{organization.description}</p>}
      </div>
      <div className="grid grid-cols-2 gap-2 max-sm:col-span-full">
        <OwnerProjectsLink owner={organization.name} />
        <Button variant="outline" size="sm" asChild>
          <Link href={ownerHref(organization.name, "settings")}><Settings2 aria-hidden />{t("settings")}</Link>
        </Button>
      </div>
    </section>

    <div className="org-overview-body">
      <OwnerRepositories repositories={repositories} label={t("organization_repositories")} />
      <section className="panel" aria-label={t("organization_members")}>
        <header className="panel-heading org-overview-panel-heading">
          <h2 className="section-label"><UsersRound size={16} aria-hidden />{t("members")}</h2>
          <span className="org-overview-panel-count">{t("member_count", { count: people.length })}</span>
        </header>
        <div className="org-people-list">
          {people.slice(0, 6).map(member => <div key={member.login} className="org-person-row">
            <Avatar name={member.login} />
            <div className="min-w-0">
              <p className="org-person-name">{member.display || member.login}</p>
              <p className="org-person-meta">@{member.login} <span aria-hidden>·</span> {t("role_" + memberRoleKey(member.role))}</p>
            </div>
          </div>)}
        </div>
        {!people.length && <p className="p-5 text-sm text-muted-foreground">{t("no_members_match_this_filter")}</p>}
      </section>
    </div>
  </div>;
}
