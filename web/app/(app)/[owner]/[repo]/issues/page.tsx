/**
 * [INPUT]: 仓库短路径与配置的 Web 数据源。
 * [OUTPUT]: 当前语言的仓库 Issue 列表与状态筛选。
 * [POS]: P0 Issue 列表路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { repositoryHref } from "@/lib/resource-routes";
import { repositoryParams } from "../route-params";
import { getTranslations } from "next-intl/server";
import { IssueBrowser } from "@/components/issue-browser";
import { readIssues } from "@/lib/opengit/data-source";
export async function generateMetadata() {
  const t = await getTranslations("issues");
  return { title: t("issues") };
}
export default async function IssuesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("issues");
  const { owner, repo } = await repositoryParams(params);
  const issues = await readIssues(`${owner}/${repo}`);
  return <><div className="mb-5 flex items-center justify-between gap-3"><h1 className="font-pixel text-4xl font-semibold">{t("issues")}</h1><span className="text-xs text-muted-foreground">{process.env.OPENGIT_WEB_DATA_SOURCE === "remote" ? "OpenGit" : t("read_only_demo")}</span></div><IssueBrowser issues={issues} newIssueHref={process.env.OPENGIT_WEB_DATA_SOURCE === "remote" ? `${repositoryHref(owner, repo)}/issues/new` : undefined} /></>;
}
