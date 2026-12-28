/**
 * [INPUT]: 组织路径、当前会话、可见组织及已核实归属的仓库。
 * [OUTPUT]: 组织成员可查看完整概览，其他访问者只能看到该所有者名下获授权的仓库。
 * [POS]: 仓库标题和组织目录共用的详情页，成员和设置子路由独立鉴权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { cache } from "react";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { OrganizationOverview, OwnerRepositories } from "@/components/access/organization-overview";
import { accessPage } from "@/lib/access/server";
import { organizationOverview } from "@/lib/access/data";
import { readRepositories, readRepositoryOwnerKind, webDataMode } from "@/lib/opengit/data-source";
import { getMembers, getOrganization } from "@/lib/directory";

async function readOrganization(owner: string) {
  if (webDataMode() === "remote") return accessPage(token => organizationOverview(token, owner));
  const organization = getOrganization(owner);
  return organization ? { organization, members: getMembers(owner) ?? [] } : null;
}

const readOverview = cache(async (org: string) => {
  const [detail, visible] = await Promise.all([readOrganization(org), readRepositories()]);
  const repositories = visible.filter(repo => repo.owner === org);
  if (!detail && (!repositories.length || await readRepositoryOwnerKind(repositories[0]) !== "organization")) return null;
  return { detail, repositories };
});

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props) {
  const { org } = await params;
  const t = await getTranslations("directory");
  const overview = await readOverview(org);
  return { title: overview ? t("organization_page_title", { org }) : t("organizations") };
}

export default async function OrganizationPage({ params }: Props) {
  const { org } = await params;
  const overview = await readOverview(org);
  if (!overview) notFound();
  const { detail, repositories } = overview;
  if (detail) {
    return <OrganizationOverview organization={detail.organization} repositories={repositories} members={detail.members} />;
  }

  return <div className="org-overview">
    <h1 className="org-overview-title">{org}</h1>
    <OwnerRepositories repositories={repositories} />
  </div>;
}
