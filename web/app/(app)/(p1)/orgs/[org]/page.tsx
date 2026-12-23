/**
 * [INPUT]: 组织路径、当前会话、组织信息和当前账号可见仓库。
 * [OUTPUT]: 组织概览、仓库列表和成员管理入口。
 * [POS]: 组织主页，成员与策略管理位于同组织的 members 子路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SectionTitle } from "@/components/terminal";
import { OrganizationOverview } from "@/components/access/organization-overview";
import { webDataMode } from "@/lib/opengit/data-source";
import { accessPage } from "@/lib/access/server";
import { organization as remoteOrganization } from "@/lib/access/data";
import { readRepositories } from "@/lib/opengit/data-source";
import { repos as fixtureRepos, type Repo } from "@/lib/fixtures";
import { getMembers, getOrganization } from "@/lib/directory";

export async function generateMetadata({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const t = await getTranslations("directory");
  return { title: t("organization_page_title", { org }) };
}

export default async function OrganizationPage({ params }: { params: Promise<{ org: string }> }) {
  const t = await getTranslations("directory");
  const { org } = await params;
  if (webDataMode() === "remote") {
    const [detail, allRepositories] = await Promise.all([accessPage(token => remoteOrganization(token, org)), readRepositories()]);
    const repositories = allRepositories.filter(repository => repository.owner === detail.organization.name);
    return <><SectionTitle kicker={t("live_directory")} title={detail.organization.name} detail={detail.organization.description} /><OrganizationOverview organization={detail.organization} repositories={repositories} members={detail.members} /></>;
  }
  const organization = getOrganization(org);
  if (!organization) notFound();
  const repositories: Repo[] = fixtureRepos.filter(repository => repository.owner === organization.name);
  return <><SectionTitle kicker={t("directory_kicker")} title={organization.name} detail={organization.description} /><OrganizationOverview organization={{ name: organization.name, description: organization.description }} repositories={repositories} members={getMembers(org) ?? []} /></>;
}
