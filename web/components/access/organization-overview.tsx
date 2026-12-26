/**
 * [INPUT]: 所有者、当前账号可见仓库和可选的组织成员信息。
 * [OUTPUT]: 组织概览、成员管理入口和所有者共用的可见仓库列表。
 * [POS]: 组织主页展示层，仓库行复用全局仓库导航。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowRight, Building2, Settings2, UsersRound } from "lucide-react";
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

export function OwnerRepositories({ repositories, label }: { repositories: Repo[]; label?: string }) {
  const t = useTranslations("directory");
  const common = useTranslations("common");
  return <section className="panel overflow-hidden" aria-label={label ?? common("repositories")}>
    <header className="panel-heading">
      <h2 className="section-label">{common("repositories")}</h2>
      <span className="text-xs text-muted-foreground">{t("repository_count", { count: repositories.length })}</span>
    </header>
    {repositories.map(repo => <RepoRow key={`${repo.owner}/${repo.name}`} repo={repo} />)}
    {!repositories.length && <p className="p-5 text-sm text-muted-foreground">{t("no_organization_repositories")}</p>}
  </section>;
}

export function OrganizationOverview({ organization, repositories, members }: { organization: Organization; repositories: Repo[]; members: OrganizationMember[] }) {
  const t = useTranslations("directory");
  const visibleMembers = members.filter(member => !member.team).slice(0, 8);
  return <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(16rem,.55fr)]">
    <div className="grid gap-5">
    <section className="panel overflow-hidden" aria-label={t("organization_details")}>
      <header className="border-b border-border bg-[#14201b] px-5 py-5 sm:px-6">
        <div className="flex min-w-0 items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center border border-border bg-background text-primary">{organization.avatarSeed ? <span className="[&_svg]:size-9"><Avatar name={organization.name} seed={organization.avatarSeed} resolve={false} /></span> : <Building2 size={20} aria-hidden />}</span>
            <div className="min-w-0"><p className="text-xs tracking-widest text-primary">{t("organization")}</p><h2 className="mt-1 break-all text-2xl font-semibold">{organization.name}</h2></div>
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
            <Link href={`/orgs/${encodeURIComponent(organization.name)}/members`} className="terminal-link inline-flex shrink-0 items-center gap-2"><UsersRound size={15} aria-hidden />{t("members")}</Link>
            <Link href={`/orgs/${encodeURIComponent(organization.name)}/settings`} className="terminal-link inline-flex shrink-0 items-center gap-2"><Settings2 size={15} aria-hidden />{t("settings")}</Link>
          </div>
        </div>
        <p className="mt-4 max-w-3xl whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{organization.description || t("no_organization_description")}</p>
      </header>
      <div className="grid gap-3 border-b border-border p-5 sm:grid-cols-2 sm:p-6">
        <div className="border border-border p-4"><p className="text-xs text-muted-foreground">{t("organization_repositories")}</p><p className="mt-2 text-2xl font-semibold text-primary">{repositories.length}</p></div>
        <Link aria-label={t("manage_organization")} href={`/orgs/${encodeURIComponent(organization.name)}/settings`} className="group flex items-center justify-between border border-border p-4 hover:bg-muted"><span><span className="block text-sm font-semibold">{t("manage_organization")}</span><span className="mt-1 block text-xs text-muted-foreground">{t("organization_members_and_policy")}</span></span><ArrowRight size={16} className="text-primary transition-transform group-hover:translate-x-1" aria-hidden /></Link>
      </div>
    </section>
    <OwnerRepositories repositories={repositories} label={t("organization_repositories")} />
    </div>
    <section className="panel overflow-hidden" aria-label={t("organization_members")}>
      <header className="panel-heading"><h2 className="section-label"><UsersRound aria-hidden />{t("members")}</h2><span className="text-xs text-muted-foreground">{t("member_count", { count: members.filter(member => !member.team).length })}</span></header>
      <div className="divide-y divide-border">
        {visibleMembers.map(member => <div key={member.login} className="flex items-center gap-3 px-4 py-3">
          <Avatar name={member.login} />
          <div className="min-w-0"><p className="truncate text-sm font-semibold">{member.display || member.login}</p><p className="truncate text-xs text-muted-foreground">@{member.login} · {t("role_" + memberRoleKey(member.role))}</p></div>
        </div>)}
      </div>
      {!visibleMembers.length && <p className="p-5 text-sm text-muted-foreground">{t("no_members_match_this_filter")}</p>}
      <Link href={`/orgs/${encodeURIComponent(organization.name)}/members`} className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-primary hover:bg-muted"><span>{t("members")}</span><ArrowRight size={14} aria-hidden /></Link>
    </section>
  </div>;
}
