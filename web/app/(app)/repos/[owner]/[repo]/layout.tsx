/**
 * [INPUT]: 仓库路径、当前账号可见的组织、运行时数据源与子页面。
 * [OUTPUT]: 区分组织与仓库入口的导航及远端模式下唯一的共享实时恢复订阅。
 * [POS]: 仓库布局，子页面切换复用同一客户端 provider。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound } from "next/navigation";
import { RepositoryEventsProvider } from "@/components/repository-events";
import { RepoChrome } from "@/components/repository";
import { organizations } from "@/lib/access/data";
import { currentSession } from "@/lib/auth/session";
import { getOrganization } from "@/lib/directory";
import { readIssues, readRepository, webDataMode } from "@/lib/opengit/data-source";
import { OpenGitGrpcError } from "@/lib/opengit/grpc";

async function canOpenOrganization(owner: string) {
  if (webDataMode() === "fixtures") return Boolean(getOrganization(owner));
  const session = await currentSession();
  if (!session || owner === session.login) return false;
  try {
    return (await organizations(session.token)).some(org => org.name === owner);
  } catch (error) {
    // 受限令牌可能只能读取仓库，组织目录不可用时仍允许访问仓库。
    if (error instanceof OpenGitGrpcError) return false;
    throw error;
  }
}

export default async function RepoLayout({ children, params }: { children: React.ReactNode; params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo: name } = await params;
  const repo = await readRepository(owner, name);
  if (!repo) notFound();
  const [issues, isOrganization] = await Promise.all([readIssues(`${owner}/${name}`), canOpenOrganization(repo.owner)]);
  const issueCount = issues.filter((item) => item.state === "OPEN").length;
  const ownerHref = isOrganization ? `/orgs/${encodeURIComponent(repo.owner)}` : `/repos?query=${encodeURIComponent(repo.owner + "/")}`;
  const content = <RepoChrome repo={repo} ownerHref={ownerHref} issueCount={issueCount}>{children}</RepoChrome>;
  return webDataMode() === "remote" ? <RepositoryEventsProvider key={`${owner}/${name}`} repo={`${owner}/${name}`}>{content}</RepositoryEventsProvider> : content;
}
