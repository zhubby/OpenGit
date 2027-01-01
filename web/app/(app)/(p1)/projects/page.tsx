/**
 * [INPUT]: 本人会话、可选的个人或组织所有者和开放状态。
 * [OUTPUT]: 按入口限定的项目列表和创建权限，直接访问 /projects 仍列出全部可见项目。
 * [POS]: 首屏就按所有者读取，拒绝无效或无权的范围，真实失败可重读。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Building2, ChevronRight, UserRound } from "lucide-react";
import { openGitClient } from "@/lib/opengit/grpc";
import { readProblem } from "@/lib/opengit/read-failure";
import { projectCounter } from "@/lib/opengit/contracts";
import { ownerHref, pathPart } from "@/lib/resource-routes";
import { projectAccess, projectSession } from "@/lib/projects/access";
import { fixtureProjects } from "@/lib/projects/fixtures";
import { projectSummary, type ProjectScope } from "@/lib/projects/model";
import { ProjectCreate } from "@/components/projects/project-create";
import { ProjectList } from "@/components/projects/project-list";

export const dynamic = "force-dynamic";
type Props = { searchParams: Promise<{ owner?: string | string[]; closed?: string | string[] }> };

export async function generateMetadata() {
  return { title: (await getTranslations("directory"))("projects_heading") };
}

async function firstPage(token: string | null, { owner, closed }: ProjectScope) {
  if (token === null) return {
    initial: fixtureProjects.filter(row => (!owner || row.owner === owner) && row.closed === closed), next: "0",
  };
  const result = await openGitClient().listProjects(token, { owner, after: "0", limit: "50", closed });
  const rows = Array.isArray(result.projects) ? result.projects : [];
  return { initial: rows.map(projectSummary), next: projectCounter(rows.at(-1)?.cursor) };
}

export default async function ProjectsPage({ searchParams }: Props) {
  const { owner: requestedOwner, closed = "0" } = await searchParams;
  if (requestedOwner !== undefined && (typeof requestedOwner !== "string" || pathPart(requestedOwner) !== requestedOwner)) notFound();
  if (closed !== "0" && closed !== "1") notFound();
  const owner = requestedOwner ?? "";
  const scope = { owner, closed: closed === "1" };
  const t = await getTranslations("directory");
  try {
    const session = await projectSession();
    const { canManage, organization } = await projectAccess(session, owner);
    const data = await firstPage(session.token, scope);
    const Icon = organization ? Building2 : UserRound;
    return <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          {owner && <Link href={ownerHref(owner)} className="mb-2 inline-flex max-w-full items-center gap-2 text-sm text-primary hover:underline">
            <Icon size={16} aria-hidden /><span className="[overflow-wrap:anywhere]">{owner}</span><ChevronRight size={14} aria-hidden />
          </Link>}
          <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("projects_heading")}</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{t(!owner ? "projects_description" : organization ? "projects_organization" : "projects_personal")}</p>
        </div>
        {canManage && <ProjectCreate key={owner} owner={owner} login={session.login} />}
      </header>
      <ProjectList key={JSON.stringify([owner, closed, data.next])} {...data} {...scope} />
    </div>;
  } catch (error) { return readProblem(error); }
}
