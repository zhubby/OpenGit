/**
 * [INPUT]: Admin 会话、组织名称或描述搜索和分页游标。
 * [OUTPUT]: 实例级组织管理列表、操作和保留搜索条件的翻页链接。
 * [POS]: 真实模式下每次页面请求复核管理员权限，演示模式按相同顺序分页。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { AdminOrganizationsView } from "@/components/admin/directory";
import { directoryQuery, fixtureOrganization, fixturePage, type DirectoryParams } from "@/lib/admin/directory";
import { readAdminOrganizationsPage } from "@/lib/admin/server";
import { organizations as fixtureOrganizations } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("organizationsTitle") }; }

function demoOrganizations({ query, after = "", limit }: { query: string; after?: string; limit: number }) {
  const rows = fixtureOrganizations.filter(org => org.name > after &&
    `${org.name} ${org.description}`.toLowerCase().includes(query.toLowerCase()));
  const { items, nextAfter } = fixturePage(rows, limit, org => org.name);
  const organizations = items.map(fixtureOrganization);
  return { organizations, nextAfter };
}

export default async function AdminOrganizationsPage({ searchParams }: { searchParams: Promise<DirectoryParams> }) {
  const { input, pagination } = directoryQuery("organizations", await searchParams);
  const page = webDataMode() === "remote" ? await readAdminOrganizationsPage(input) : demoOrganizations(input);
  return <AdminOrganizationsView page={page} query={input.query} limit={input.limit} pagination={pagination(page.nextAfter)} />;
}
