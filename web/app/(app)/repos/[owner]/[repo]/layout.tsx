/**
 * [INPUT]: 仓库路径、运行时数据源与子页面。
 * [OUTPUT]: 所有者详情与仓库概览导航及远端模式下唯一的共享实时恢复订阅。
 * [POS]: 仓库布局，子页面切换复用同一客户端 provider。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { RepositoryEventsProvider } from "@/components/repository-events";
import { RepoChrome } from "@/components/repository";
import { readIssues, readRepository, readVisibleOrganizationNames, webDataMode } from "@/lib/opengit/data-source";

export default async function RepoLayout({ children, params }: { children: React.ReactNode; params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo: name } = await params;
  const repo = await readRepository(owner, name);
  if (!repo) notFound();
  const issues = await readIssues(`${owner}/${name}`);
  const issueCount = issues.filter((item) => item.state === "OPEN").length;
  const organizations = await readVisibleOrganizationNames();
  const ownerKind = organizations.has(owner.toLowerCase()) ? "organization" : "user";
  const content = <RepoChrome repo={repo} ownerKind={ownerKind} issueCount={issueCount}>{children}</RepoChrome>;
  return webDataMode() === "remote" ? <RepositoryEventsProvider key={`${owner}/${name}`} repo={`${owner}/${name}`}>{content}</RepositoryEventsProvider> : content;
}
