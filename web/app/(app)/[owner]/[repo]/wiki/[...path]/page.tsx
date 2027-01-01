/**
 * [INPUT]: 正式仓库短路径、分段 Wiki 路径与最新修订历史。
 * [OUTPUT]: 双语页面标题、与历史一致的正文或删除记录和当前账号权限。
 * [POS]: Wiki 详情路由，通过最新修订号读取正文，已删除页面保留恢复入口。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { WikiDetailPage } from "@/components/knowledge/wiki-detail-page";
import { parseWikiPath, type WikiEntry } from "@/lib/knowledge";
import { openGitClient } from "@/lib/opengit/grpc";
import { knowledgeContext, knowledgeProblem, samplePage } from "@/lib/opengit/knowledge";
import { repositoryParams } from "../../route-params";

type Props = { params: Promise<{ owner: string; repo: string; path: string[] }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo, path } = await repositoryParams(params);
  const decoded = parseWikiPath(path);
  if (!decoded) notFound();
  const t = await getTranslations("repository");
  return { title: `${decoded} · ${owner}/${repo} · ${t("wiki")}` };
}

export default async function RepoWikiDetailPage({ params }: Props) {
  const { owner, repo: name, path: segments } = await repositoryParams(params);
  const path = parseWikiPath(segments);
  if (!path) notFound();
  try {
    const { repo, session, access } = await knowledgeContext(owner, name);
    if (!session && (repo !== "alice/demo" || path !== samplePage.path)) notFound();
    const result = session
      ? await openGitClient().listWikiHistory(session.token, { repo, path, limit: "20" })
      : { versions: [samplePage], next: "0" };
    const versions = result.versions as WikiEntry[];
    const latest = versions[0];
    if (!latest) notFound();
    const page = session && latest.action !== "deleted"
      ? await openGitClient().getWikiPage(session.token, { repo, path, version: latest.version }) as WikiEntry
      : latest;
    return <WikiDetailPage key={JSON.stringify([repo, path, page.version])} repo={repo} access={access}
      page={page} initialHistory={{ versions, next: String(result.next) }} />;
  } catch (error) { return knowledgeProblem(error); }
}
