/**
 * [INPUT]: 正式仓库短路径、当前账号及 Wiki 快照。
 * [OUTPUT]: 双语标题、首批页面摘要和新建权限。
 * [POS]: Wiki 目录路由，列表不加载整篇正文。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { WikiPage } from "@/components/knowledge/wiki-page";
import type { WikiEntry } from "@/lib/knowledge";
import { openGitClient } from "@/lib/opengit/grpc";
import { knowledgeContext, knowledgeProblem, samplePage } from "@/lib/opengit/knowledge";
import { repositoryParams } from "../route-params";

type Props = { params: Promise<{ owner: string; repo: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  const t = await getTranslations("repository");
  return { title: `${owner}/${repo} · ${t("wiki")}` };
}

export default async function RepoWikiPage({ params }: Props) {
  const { owner, repo: name } = await repositoryParams(params);
  try {
    const { repo, session, access } = await knowledgeContext(owner, name);
    const result = session
      ? await openGitClient().listWikiPages(session.token, { repo, limit: "50" })
      : { pages: repo === "alice/demo" ? [samplePage] : [], next: "0", snapshot: "0" };
    return <WikiPage key={repo} repo={repo} access={access} initial={{
      pages: result.pages as WikiEntry[], next: String(result.next), snapshot: String(result.snapshot),
    }} />;
  } catch (error) { return knowledgeProblem(error); }
}
