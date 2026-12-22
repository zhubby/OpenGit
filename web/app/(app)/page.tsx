/**
 * [INPUT]: 配置的数据源与当前账号可见的仓库、本人星标、Issue 和通知。
 * [OUTPUT]: 当前语言的个人主页、仓库概览与最近活动。
 * [POS]: 点击 OpenGit 标志返回的个人主页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { PixelIcon } from "@/components/pixel-icons";
import { ArrowRight, MessageSquare } from "lucide-react";
import { ActivityStream, RepoRow } from "@/components/app-shell";
import { NotificationList } from "@/components/notification-list";
import { WorkspaceBanner } from "@/components/workspace-banner";
import { readAcrossRepositories, readCommitLog, readEvents, readIssues, readMergeRequests, readRepositoriesWithStars, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";
import { WorkspaceStats } from "@/components/workspace-stats";
import { WorkspaceMergeRequests } from "@/components/workspace-merge-requests";

export async function generateMetadata() { return { title: (await getTranslations("common"))("home") }; }

export default async function HomePage() {
  const t = await getTranslations("workspace");
  const repos = await readRepositoriesWithStars();
  const remote = webDataMode() === "remote";
  const account = remote ? await currentSession() : null;
  const open = !remote
    ? (await import("@/lib/fixtures")).issues.filter(issue => issue.kind !== "mr" && issue.state === "OPEN")
    : (await readAcrossRepositories(repos, repo => readIssues(`${repo.owner}/${repo.name}`))).flat().filter(issue => issue.state === "OPEN");
  const activities = remote
    ? (await readAcrossRepositories(repos, repo => readEvents(`${repo.owner}/${repo.name}`))).flat().sort((a, b) => b.created.localeCompare(a.created))
    : await readEvents();

  const openIssues = open;
  const mergeRequests = remote
    ? (await readAcrossRepositories(repos, repo => readMergeRequests(`${repo.owner}/${repo.name}`))).flat()
    : await readMergeRequests("alice/demo");
  const contributionDays = Array.from({ length: 90 }, () => 0);
  if (remote && account) {
    const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
    const commits = (await readAcrossRepositories(repos, repo => readCommitLog(`${repo.owner}/${repo.name}`, repo.branch))).flat();
    for (const commit of commits) {
      if (commit.author.toLowerCase() !== account.login.toLowerCase()) continue;
      const timestamp = Number(commit.created) * 1000;
      const day = Math.floor((Date.now() - timestamp) / (24 * 60 * 60 * 1000));
      if (timestamp >= cutoff && day >= 0 && day < contributionDays.length) contributionDays[contributionDays.length - 1 - day]++;
    }
  }

  return <>
    <WorkspaceBanner repoCount={repos.length} issueCount={openIssues.length} login={account?.login} display={account ? account.display || account.login : undefined} />
    <div className="mb-5 grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-6">
      <WorkspaceStats repoCount={repos.length} issueCount={openIssues.length} mergeRequestCount={mergeRequests.filter(item => item.state.toLowerCase() === "open" && !item.draft).length} contributionDays={contributionDays} />
      <WorkspaceMergeRequests items={mergeRequests} />
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-6">
      <div className="grid gap-5 lg:gap-6">
        <section className="panel" id="repositories" aria-label={t("recent_repositories")}>
          <div className="panel-heading">
            <h2 className="section-label"><PixelIcon name="repo" />{t("repositories")}</h2>
            <Link href="/repos" className="terminal-link flex items-center gap-1">{t("view_all")} <ArrowRight size={14} aria-hidden /></Link>
          </div>
          {repos.map(repo => <RepoRow key={repo.owner + "/" + repo.name} repo={repo} />)}
        </section>
        <section className="panel scroll-mt-4" id="issues" aria-label={t("open_issues_label")}>
          <div className="panel-heading">
            <h2 className="section-label"><PixelIcon name="issue" />{t("open_issues_label")}</h2>
            <span className="text-xs text-muted-foreground">{t("across_all_repos")}</span>
          </div>
          {openIssues.map(issue => <Link key={issue.repo + issue.number} href={"/repos/" + issue.repo + "/issues/" + issue.number}
            className="flex items-center gap-3 border-b border-border px-4 py-3.5 text-[13px] last:border-0 hover:bg-muted sm:px-5">
            <span className="text-primary">#{issue.number}</span>
            <span className="min-w-0 flex-1">{issue.title}
              <span className="mt-1 block text-xs text-muted-foreground">{issue.repo} · {issue.author} · <DisplayTime value={issue.updated} /></span>
            </span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground"><MessageSquare size={14} aria-hidden />{issue.comments ?? "—"}</span>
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
