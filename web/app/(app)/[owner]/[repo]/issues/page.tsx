/**
 * [INPUT]: 仓库短路径与配置的 Web 数据源。
 * [OUTPUT]: 当前语言的仓库 Issue 列表、状态筛选与按权限开放的标签管理。
 * [POS]: 仓库 Issue 列表路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { repositoryHref } from "@/lib/resource-routes";
import { repositoryParams } from "../route-params";
import { getTranslations } from "next-intl/server";
import { IssueBrowser } from "@/components/issue-browser";
import { currentSession } from "@/lib/auth/session";
import { issueMetadata } from "@/lib/issues/metadata";
import { readIssues, readRepository, webDataMode } from "@/lib/opengit/data-source";
export async function generateMetadata() {
  const t = await getTranslations("issues");
  return { title: t("issues") };
}
export default async function IssuesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("issues");
  const { owner, repo } = await repositoryParams(params);
  const remote = webDataMode() === "remote";
  const [issues, repository, session] = await Promise.all([
    readIssues(`${owner}/${repo}`), readRepository(owner, repo), remote ? currentSession() : null,
  ]);
  const writable = remote && repository && !repository.archived;
  const canTriage = writable && Number(repository.role) >= 2;
  const metadata = session && repository?.id && (canTriage || issues.some(issue => issue.labels.length))
    ? await issueMetadata(session.token, repository.id) : undefined;
  return <>
    <div className="mb-5 flex items-center justify-between gap-3">
      <h1 className="font-pixel text-4xl font-semibold">{t("issues")}</h1>
      <span className="text-xs text-muted-foreground">{remote ? "OpenGit" : t("read_only_demo")}</span>
    </div>
    <IssueBrowser issues={issues} labels={metadata?.knownLabels} manager={canTriage ? { owner, repo } : undefined}
      archived={repository?.archived} newIssueHref={writable ? `${repositoryHref(owner, repo)}/issues/new` : undefined} />
  </>;
}
