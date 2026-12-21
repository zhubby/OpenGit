/**
 * [INPUT]: 当前身份、配置数据源与真实组织或独立演示目录。
 * [OUTPUT]: 当前语言的组织列表和真实创建入口，演示保留原型摘要。
 * [POS]: 组织权限入口，远端模式固定 RPC，不回退演示数据。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { DisplayTime } from "@/components/localized-data";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowUpRight, Building2, ShieldCheck, UsersRound } from "lucide-react";
import { SectionTitle } from "@/components/terminal";
import { LiveOrganizations, OrganizationForm } from "@/components/access/organizations";
import { webDataMode } from "@/lib/opengit/data-source";
import { accessPage } from "@/lib/access/server";
import { organizations as remoteOrganizations } from "@/lib/access/data";
import { organizations, roleNames } from "@/lib/directory";

export async function generateMetadata() {
  const t = await getTranslations("directory");
  return { title: t("organizations") };
}

export default async function OrganizationsPage() {
  const t = await getTranslations("directory");
  if (webDataMode() === "remote") return <><SectionTitle kicker={t("live_directory")} title={t("organizations")} detail={t("directory_description")} /><div className="grid gap-5"><LiveOrganizations organizations={await accessPage(remoteOrganizations)} /><OrganizationForm /></div></>;
  return <>
    <SectionTitle kicker={t("directory_kicker")} title={t("organizations")} detail={t("directory_description")} />
    <div className="mb-5 flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck size={15} className="text-primary" aria-hidden />{t("full_session_read_only_demo")}</div>
    <section className="panel" aria-label={t("organization_directory")}>
      <header className="panel-heading"><h2 className="section-label"><Building2 aria-hidden />{t("visible_organizations")} <span className="text-[var(--amber)]">{organizations.length}</span></h2><span className="text-xs text-muted-foreground">{t("list_organizations")}</span></header>
      {organizations.map((organization) => <Link key={organization.name} href={`/orgs/${organization.name}/members`} className="group flex flex-wrap items-center gap-4 border-b border-border px-4 py-5 last:border-0 hover:bg-muted sm:px-5">
        <span className="grid size-10 place-items-center border border-border bg-background text-primary"><Building2 size={19} aria-hidden /></span>
        <span className="min-w-0 flex-1"><span className="block text-base font-semibold group-hover:text-primary">{organization.name}</span><span className="mt-1 block text-sm text-muted-foreground">{organization.description}</span><span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"><span className="flex items-center gap-1"><UsersRound size={13} aria-hidden />{t("member_count", {count: organization.memberCount})}</span><span>{t("repository_count", {count: organization.repositoryCount})}</span><span>{t("updated")} <DisplayTime value={organization.updated} /></span></span></span>
        <span className="flex items-center gap-2 border border-border px-2 py-1 text-xs text-primary">{t("default_role", {role: t("role_" + roleNames[organization.defaultRole])})} <ArrowUpRight size={14} aria-hidden /></span>
      </Link>)}
    </section>
    <div className="mt-5"><OrganizationForm readOnly /></div>
  </>;
}
