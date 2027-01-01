/**
 * [INPUT]: 项目标识、当前会话和看板资源。
 * [OUTPUT]: 通过同一次授权读取生成的双语页面标题和跨仓项目看板。
 * [POS]: 项目详情入口，按请求复用项目、列与卡片。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { cache } from "react";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { ProjectBoard } from "@/components/projects/project-board";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ project: string }> };

const readBoard = cache(async (project: string) => {
  if (webDataMode() !== "remote") {
    if (project !== "00000000000040008000000000000001") notFound();
    return {
      project: { id: project, owner: "studio", name: "Roadmap", description: "Project planning", closed: false, version: "1" },
      columns: [{ id: "1", name: "Todo", position: "1" }, { id: "2", name: "Doing", position: "2" }, { id: "3", name: "Done", position: "3" }],
      items: [],
    };
  }
  const session = await currentSession();
  if (!session) redirect("/login");
  const client = openGitClient();
  try {
    const [row, columns, items] = await Promise.all([
      client.getProject(session.token, { project }),
      client.listProjectColumns(session.token, { project }),
      client.listProjectItems(session.token, { project, column: "0", after: "0", limit: "500" }),
    ]);
    return {
      project: {
        id: String(row.id ?? project), owner: String(row.owner ?? ""), name: String(row.name ?? project),
        description: String(row.description ?? ""), closed: row.closed === true, version: String(row.version ?? "0"),
      },
      columns: Array.isArray(columns.columns) ? columns.columns.map(column => ({
        id: String(column.id ?? ""), name: String(column.name ?? ""), position: String(column.position ?? "0"),
      })) : [],
      items: Array.isArray(items.items) ? items.items.map(item => ({
        id: String(item.id ?? ""), repo: String(item.repo ?? ""), number: String(item.number ?? "0"),
        column: String(item.column ?? "0"), note: String(item.note ?? ""), position: String(item.position ?? "0"),
      })) : [],
    };
  } catch { notFound(); }
});

export async function generateMetadata({ params }: Props) {
  const t = await getTranslations("common");
  const { project } = await readBoard((await params).project);
  return { title: t("projectBoardTitle", { name: project.name }) };
}

export default async function ProjectPage({ params }: Props) {
  const data = await readBoard((await params).project);
  return <ProjectBoard project={data.project} initialColumns={data.columns} initialItems={data.items} />;
}
