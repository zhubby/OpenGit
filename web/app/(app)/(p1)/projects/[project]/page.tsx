/**
 * [INPUT]: 项目 ID、当前会话、项目归属、直接成员和可见仓库。
 * [OUTPUT]: 从项目实际所有者生成返回范围，按权限展示跨仓看板和精简工作项。
 * [POS]: 详情页与标题共用单次项目读取，仓库目录按请求复用顶栏数据。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { status } from "@grpc/grpc-js";
import { cache } from "react";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { entries } from "@/lib/access/contracts";
import { readRepositories } from "@/lib/opengit/data-source";
import { openGitClient, OpenGitGrpcError } from "@/lib/opengit/grpc";
import { readProblem } from "@/lib/opengit/read-failure";
import { projectAccess, projectSession } from "@/lib/projects/access";
import { fixtureBoard, fixtureProjects } from "@/lib/projects/fixtures";
import { cardSummary, projectSummary } from "@/lib/projects/model";
import { ProjectBoard } from "@/components/projects/project-board";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ project: string }> };

const readProject = cache(async (id: string) => {
  const session = await projectSession();
  if (session.token === null) {
    const project = fixtureProjects.find(row => row.id === id);
    if (!project) notFound();
    return { project, session };
  }
  try {
    const row = await openGitClient().getProject(session.token, { project: id });
    return { project: projectSummary(row), session };
  } catch (error) {
    if (error instanceof OpenGitGrpcError && [status.NOT_FOUND, status.PERMISSION_DENIED].includes(error.code)) notFound();
    throw error;
  }
});

async function readBoard(id: string) {
  const { project, session } = await readProject(id);
  const { canManage } = await projectAccess(session, project.owner);
  const repositories = (await readRepositories()).map(repo => ({
    id: repo.id ?? repo.owner + "/" + repo.name, name: repo.owner + "/" + repo.name,
  }));
  const common = { repositories, writable: canManage && !project.closed };
  if (session.token === null) return { ...common, ...fixtureBoard(project), next: "" };
  const client = openGitClient();
  const [columns, page] = await Promise.all([
    client.listProjectColumns(session.token, { project: id }),
    client.listProjectItems(session.token, { project: id, column: "0", after: "0", limit: "200" }),
  ]);
  const items = entries(page, "items").map(cardSummary);
  // 体积也会截断卡片页，不能用条数判断是否已经到末尾。
  const after = items.at(-1)?.id;
  let next = "";
  if (after) {
    const more = await client.listProjectItems(session.token, { project: id, column: "0", after, limit: "1" });
    if (entries(more, "items").length) next = after;
  }
  return {
    ...common, project, items, next,
    columns: entries(columns, "columns").map(row => ({ id: String(row.id), name: String(row.name) })),
  };
}

export async function generateMetadata({ params }: Props) {
  const t = await getTranslations("common");
  try {
    const { project } = await readProject((await params).project);
    return { title: t("projectBoardTitle", { name: project.name }) };
  } catch (error) {
    if (!(error instanceof OpenGitGrpcError)) throw error;
    return { title: (await getTranslations("directory"))("projects_heading") };
  }
}

export default async function ProjectPage({ params }: Props) {
  try {
    const data = await readBoard((await params).project);
    return <ProjectBoard key={data.project.id} {...data} />;
  } catch (error) { return readProblem(error); }
}
