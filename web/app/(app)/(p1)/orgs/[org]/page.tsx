/**
 * [INPUT]: 所有者路径、当前会话、可见组织及仓库。
 * [OUTPUT]: 组织成员可查看完整概览，其他访问者只能看到该所有者名下获授权的仓库。
 * [POS]: 仓库标题和组织目录共用的详情页，成员和设置子路由独立鉴权。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { cache } from "react";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { OrganizationOverview } from "@/components/access/organization-overview";
import { accessPage } from "@/lib/access/server";
import { organizationOverview } from "@/lib/access/data";
import { readRepositories, webDataMode } from "@/lib/opengit/data-source";
import { getMembers, getOrganization } from "@/lib/directory";

const readOrganization = cache(async (owner: string) => {
  if (webDataMode() === "remote") return accessPage(token => organizationOverview(token, owner));
  const organization = getOrganization(owner);
  return organization ? { organization, members: getMembers(owner) ?? [] } : null;
});

type Props = { params: Promise<{ org: string }> };

export async function generateMetadata({ params }: Props) {
  const { org } = await params;
  const t = await getTranslations("directory");
  const detail = await readOrganization(org);
  return { title: detail ? t("organization_page_title", { org }) : t("owner_page_title", { owner: org }) };
}

export default async function OrganizationPage({ params }: Props) {
  const { org } = await params;
  const [detail, visible] = await Promise.all([readOrganization(org), readRepositories()]);
  const repositories = visible.filter(repo => repo.owner === org);
  if (detail) {
    return <OrganizationOverview organization={detail.organization} repositories={repositories} members={detail.members} />;
  }

  if (repositories.length) redirect(`/users/${encodeURIComponent(org)}`);
  notFound();
}
