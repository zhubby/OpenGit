/**
 * [INPUT]: Admin 会话、项目搜索、所有者、关闭状态与分页游标。
 * [OUTPUT]: 实例级项目管理列表、操作和保留筛选条件的翻页链接。
 * [POS]: 真实模式下每次页面请求复核管理员权限，演示模式按相同规则分页。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { AdminProjectsView } from "@/components/admin/directory";
import { directoryQuery, fixturePage, type DirectoryParams } from "@/lib/admin/directory";
import { readAdminProjectsPage } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("projectsTitle") }; }

const fixtureProjects = [
  { id: "00000000000040008000000000000001", owner: "studio", name: "roadmap", description: "Small tools with a deliberate surface area.", closed: false, version: "1", updated: "0", cursor: "1" },
  { id: "00000000000040008000000000000002", owner: "infra", name: "operations", description: "Operations and policy planning.", closed: true, version: "2", updated: "0", cursor: "2" },
];

function demoProjects({ query, owner, after = "0", includeClosed, limit }: ReturnType<typeof directoryQuery>["input"]) {
  const rows = fixtureProjects.filter(project => BigInt(project.cursor) > BigInt(after) &&
    (includeClosed || !project.closed) && (!owner || project.owner === owner.toLowerCase()) &&
    `${project.owner}/${project.name} ${project.description}`.toLowerCase().includes(query.toLowerCase()));
  const { items, nextAfter } = fixturePage(rows, limit, project => project.cursor);
  return { projects: items, nextAfter };
}

export default async function AdminProjectsPage({ searchParams }: { searchParams: Promise<DirectoryParams> }) {
  const { input, pagination } = directoryQuery("projects", await searchParams);
  const page = webDataMode() === "remote" ? await readAdminProjectsPage(input) : demoProjects(input);
  return <AdminProjectsView page={page} query={input.query} owner={input.owner} includeClosed={input.includeClosed}
    limit={input.limit} pagination={pagination(page.nextAfter)} />;
}
