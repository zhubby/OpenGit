/**
 * [INPUT]: 当前账号、可见仓库、Issue 和通知状态。
 * [OUTPUT]: 当前账号的工作区概览和近期活动。
 * [POS]: Web 首页，远端模式读取真实会话与授权数据，保留演示样例。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { PixelIcon } from "@/components/pixel-icons";
import { ArrowRight, MessageSquare } from "lucide-react";
import { ActivityStream, RepoRow } from "@/components/app-shell";
import { NotificationList } from "@/components/notification-list";
import { WorkspaceBanner } from "@/components/workspace-banner";
import { readEvents, readIssues, readRepositories, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";

export default async function HomePage() {
  const repos = await readRepositories();
  const remote = webDataMode() === "remote";
  const account = remote ? await currentSession() : null;
  const open = !remote
    ? (await import("@/lib/fixtures")).issues.filter(issue => issue.kind !== "mr" && issue.state === "OPEN")
    : (await Promise.all(repos.map(repo => readIssues(`${repo.owner}/${repo.name}`)))).flat().filter(issue => issue.state === "OPEN");
  const activities = remote
    ? (await Promise.all(repos.map(repo => readEvents(`${repo.owner}/${repo.name}`)))).flat().sort((a, b) => b.created.localeCompare(a.created))
    : await readEvents();

  const openIssues = open;

  return <>
    <WorkspaceBanner repoCount={repos.length} issueCount={openIssues.length} login={account?.login} display={account ? account.display || account.login : undefined} />
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:gap-6">
      <div className="grid gap-5 lg:gap-6">
        <section className="panel" id="repositories" aria-label="Recent repositories">
          <div className="panel-heading">
            <h2 className="section-label"><PixelIcon name="repo" />Repositories</h2>
            <Link href="/repos" className="terminal-link flex items-center gap-1">View all <ArrowRight size={14} aria-hidden /></Link>
          </div>
          {repos.map(repo => <RepoRow key={repo.owner + "/" + repo.name} repo={repo} />)}
        </section>
        <section className="panel scroll-mt-4" id="issues" aria-label="Open issues">
          <div className="panel-heading">
            <h2 className="section-label"><PixelIcon name="issue" />Open issues</h2>
            <span className="text-xs text-muted-foreground">Across all repos</span>
          </div>
          {openIssues.map(issue => <Link key={issue.repo + issue.number} href={"/repos/" + issue.repo + "/issues/" + issue.number}
            className="flex items-center gap-3 border-b border-border px-4 py-3.5 text-[13px] last:border-0 hover:bg-muted sm:px-5">
            <span className="text-primary">#{issue.number}</span>
            <span className="min-w-0 flex-1">{issue.title}
              <span className="mt-1 block text-xs text-muted-foreground">{issue.repo} · {issue.author} · {issue.updated}</span>
            </span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground"><MessageSquare size={14} aria-hidden />{issue.comments}</span>
          </Link>)}
        </section>
      </div>
      <div className="grid gap-5 lg:gap-6">
        <NotificationList compact />
        <ActivityStream items={activities} history={remote} />
      </div>
    </div>
  </>;
}
