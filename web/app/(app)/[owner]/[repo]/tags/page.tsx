/**
 * [INPUT]: 正式短路径、当前会话可见仓库及有效角色和归档状态。
 * [OUTPUT]: 独立的 Git 标签页，演示与普通读者只读，未归档仓库的维护者和管理员可管理。
 * [POS]: 仓库导航中发布与仓库设置之间的标签入口，真实读写经同源 BFF 鉴权。
 * [PROTOCOL]: 修改后核对路由规范、web/AGENTS.md 和项目地图。
 */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { RepositoryTags } from "@/components/repository-tags";
import { fixtureTags } from "@/lib/commit-fixtures";
import { readRepository, webDataMode } from "@/lib/opengit/data-source";
import { canMaintainRepository } from "@/lib/repository-settings";
import { repositoryParams } from "../route-params";

type Props = { params: Promise<{ owner: string; repo: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  const t = await getTranslations("repository");
  return { title: `${owner}/${repo} · ${t("tags")}` };
}

export default async function TagsPage({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  const repository = await readRepository(owner, repo);
  if (!repository) notFound();
  const path = `${repository.owner}/${repository.name}`;
  const remote = webDataMode() === "remote";
  return <RepositoryTags key={path} repo={path}
    canManage={remote && canMaintainRepository(repository.role) && !repository.archived}
    fixtureTags={remote ? undefined : fixtureTags(path)} />;
}
