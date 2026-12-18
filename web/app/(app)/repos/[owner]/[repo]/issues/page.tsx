/**
 * [INPUT]: 当前仓库的路径参数。
 * [OUTPUT]: 仓库内独立于 MR 的 Issue 列表。
 * [POS]: Issue 列表路由，仓库存在性由共享布局确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { IssueBrowser } from "@/components/issue-browser";
import { issuesForRepo } from "@/lib/issues";

export const metadata = { title: "Issues" };

export default async function IssuesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  return <>
    <div className="mb-5 flex items-center justify-between gap-3">
      <h1 className="font-pixel text-4xl font-semibold">Issues</h1>
      <span className="text-xs text-muted-foreground">Read-only demo</span>
    </div>
    <IssueBrowser issues={issuesForRepo(owner + "/" + repo)} />
  </>;
}
