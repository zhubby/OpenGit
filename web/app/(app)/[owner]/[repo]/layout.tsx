/**
 * [INPUT]: 仓库短路径、可见仓库的所有者身份、运行时数据源与子页面。
 * [OUTPUT]: 支持读取失败后安全刷新，所有者详情与仓库概览导航及远端模式下唯一的共享实时恢复订阅。
 * [POS]: 仓库布局，子页面切换复用同一客户端 provider。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { readProblem } from "@/lib/opengit/read-failure";
import { repositoryParams } from "./route-params";
import { notFound } from "next/navigation";
import { RepositoryEventsProvider } from "@/components/repository-events";
import { RepoChrome } from "@/components/repository";
import { readIssues, readRepository, readRepositoryOwnerKind, webDataMode } from "@/lib/opengit/data-source";

export default async function RepoLayout({ children, params }: { children: React.ReactNode; params: Promise<{ owner: string; repo: string }> }) {
  try {
    const { owner, repo: name } = await repositoryParams(params);
    const repo = await readRepository(owner, name);
    if (!repo) notFound();
    const [issues, ownerKind] = await Promise.all([readIssues(`${owner}/${name}`), readRepositoryOwnerKind(repo)]);
    const issueCount = issues.filter((item) => item.state === "OPEN").length;
    const content = <RepoChrome repo={repo} ownerKind={ownerKind} issueCount={issueCount}>{children}</RepoChrome>;
    return webDataMode() === "remote" ? <RepositoryEventsProvider key={`${owner}/${name}`} repo={`${owner}/${name}`}>{content}</RepositoryEventsProvider> : content;
  } catch (error) { return readProblem(error); }
}
