/**
 * [INPUT]: Admin 会话和组织名。
 * [OUTPUT]: 实例级组织详情、管理操作与聚合统计。
 * [POS]: 真实模式复核管理员权限，演示模式仅展示样例。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { AdminOrganizationView } from "@/components/admin/directory";
import { fixtureOrganization } from "@/lib/admin/directory";
import { readAdminOrganizationPage } from "@/lib/admin/server";
import { organizations } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";

export default async function AdminOrganizationPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const organization = webDataMode() === "remote" ? await readAdminOrganizationPage(org)
    : fixtureOrganization(organizations.find(item => item.name === org) ?? notFound());
  return <AdminOrganizationView organization={organization} />;
}
