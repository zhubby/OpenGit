/**
 * [INPUT]: 当前身份、配置数据源与真实组织或独立演示目录。
 * [OUTPUT]: 组织目录和指向各组织主页的短链接。
 * [POS]: 组织权限入口，远端模式固定 RPC，不回退演示数据。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { Building2, FolderGit2, Plus, ShieldCheck, UsersRound } from "lucide-react";
import { SectionTitle } from "@/components/terminal";
import { OrganizationDirectory, type OrganizationListItem } from "@/components/access/organizations";
import { Button } from "@/components/ui/button";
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
  if (webDataMode() === "remote") {
    const visible = await accessPage(remoteOrganizations);
    const items: OrganizationListItem[] = visible.map(organization => ({ ...organization, role: t("organization_member") }));
    return <OrganizationPageContent kicker={t("live_directory")} organizations={items} />;
  }
  const items: OrganizationListItem[] = organizations.map(organization => ({ ...organization, role: t("default_role", { role: t("role_" + roleNames[organization.defaultRole]) }) }));
  return <OrganizationPageContent kicker={t("directory_kicker")} organizations={items} demo />;
}

async function OrganizationPageContent({ kicker, organizations: items, demo = false }: { kicker: string; organizations: OrganizationListItem[]; demo?: boolean }) {
  const t = await getTranslations("directory");
  const memberTotal = items.reduce((total, organization) => total + (organization.memberCount ?? 0), 0);
  const repositoryTotal = items.reduce((total, organization) => total + (organization.repositoryCount ?? 0), 0);
  return <>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <SectionTitle kicker={kicker} title={t("organizations")} detail={t("directory_description")} />
      <Button asChild className="mt-1"><Link href="/organizations/new"><Plus aria-hidden />{t("create_organization")}</Link></Button>
    </div>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-y border-border py-3 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-2"><ShieldCheck size={15} className="text-primary" aria-hidden />{demo ? t("full_session_read_only_demo") : t("directory_status")}</span>
      <span className="font-mono text-[11px] uppercase tracking-wider">{t("directory_status_detail")}</span>
    </div>
    <div className="mb-5 grid gap-px border border-border bg-border sm:grid-cols-3" aria-label={t("organization_summary")}>
      <SummaryStat icon={<Building2 aria-hidden />} label={t("visible_organizations")} value={items.length} />
      <SummaryStat icon={<UsersRound aria-hidden />} label={t("total_members")} value={memberTotal || "—"} />
      <SummaryStat icon={<FolderGit2 aria-hidden />} label={t("total_repositories")} value={repositoryTotal || "—"} />
    </div>
    <OrganizationDirectory organizations={items} />
  </>;
}

function SummaryStat({ icon, label, value }: { icon: ReactNode; label: string; value: string | number }) {
  return <div className="bg-[#101816] px-4 py-4 sm:px-5"><div className="section-label text-muted-foreground">{icon}{label}</div><p className="mt-2 font-pixel text-2xl text-foreground">{value}</p></div>;
}
