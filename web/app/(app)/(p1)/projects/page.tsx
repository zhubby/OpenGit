/**
 * [INPUT]: 当前会话、本人和可见组织的项目首屏。
 * [OUTPUT]: 双语跨仓项目目录、独立建项目表单和首屏读取失败后的重试。
 * [POS]: 项目入口，真实读取失败不显示演示数据或空列表。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { readProblem } from "@/lib/opengit/read-failure";
import { projectCounter } from "@/lib/opengit/contracts";
import { ProjectCreate } from "@/components/projects/project-create";
import { ProjectList } from "@/components/projects/project-list";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: (await getTranslations("directory"))("projects_heading") };
}

async function FirstPage() {
  if (webDataMode() !== "remote") {
    return <ProjectList initial={[{ id: "00000000000040008000000000000001", owner: "studio", name: "Roadmap", description: "Project planning" }]} next="0" />;
  }
  const session = await currentSession();
  if (!session) redirect("/login");
  try {
    const result = await openGitClient().listProjects(session.token, { owner: "", after: "0", limit: "50", closed: false });
    const rows = Array.isArray(result.projects) ? result.projects : [];
    const projects = rows.map(({ id, owner, name, description }) => ({ id, owner, name, description }));
    const next = projectCounter(rows.at(-1)?.cursor);
    return <ProjectList key={next} initial={projects} next={next} />;
  } catch (error) { return readProblem(error); }
}

export default async function ProjectsPage() {
  const t = await getTranslations("directory");
  return <div className="space-y-5">
    <header>
      <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("projects_heading")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("projects_description")}</p>
    </header>
    <ProjectCreate />
    <FirstPage />
  </div>;
}
