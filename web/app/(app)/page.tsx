/**
 * [INPUT]: 配置的数据源与当前账号可见的仓库、本人星标、Issue 和通知。
 * [OUTPUT]: 当前语言的个人工作台，按待处理事项、继续工作、我的工作、活动和统计排列。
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
import { HomeBanner } from "@/components/home-banner";
import { readHomeSummary, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";
import { HomeStats } from "@/components/home-stats";
import { HomeMergeRequests } from "@/components/home-merge-requests";
import { DEFAULT_HOME_LAYOUT, projectHomeLayout } from "@/lib/account/home-layout";
import { openGitClient } from "@/lib/opengit/grpc";

export async function generateMetadata() { return { title: (await getTranslations("common"))("home") }; }

export default async function HomePage() {
  const t = await getTranslations("home");
  const summary = await readHomeSummary();
  const remote = webDataMode() === "remote";
  const account = remote ? await currentSession() : null;
  const { repositories: repos, recentRepositories, pendingNotifications, openIssues, openIssueCount, mergeRequests, activities, stats } = summary;
  const layout = remote && account ? await (async () => {
    try { return projectHomeLayout(await openGitClient().getHomeLayout(account.token)); }
    catch { return { blocks: [...DEFAULT_HOME_LAYOUT], version: "0" }; }
  })() : { blocks: [...DEFAULT_HOME_LAYOUT], version: "0" };
  const renderBlock = (block: string) => {
    switch (block) {
      case "welcome":
        return <HomeBanner repoCount={repos.length} issueCount={openIssueCount} login={account?.login} display={account ? account.display || account.login : undefined} />;
      case "pending":
        return <div className="mb-5"><NotificationList compact compactTitle="pending" items={remote ? undefined : pendingNotifications} maxItems={8} /></div>;
      case "recent-repositories":
        return <section className="panel" id="repositories" aria-label={t("recent_repositories")}>
          <div className="panel-heading"><h2 className="section-label"><PixelIcon name="repo" />{t("continue_work")}</h2><Link href="/repos" className="terminal-link flex items-center gap-1">{t("view_all")} <ArrowRight size={14} aria-hidden /></Link></div>
          {recentRepositories.map(repo => <RepoRow key={repo.owner + "/" + repo.name} repo={repo} />)}
          {!recentRepositories.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_repositories")}</p>}
        </section>;
      case "my-work": {
        const visibleIssues = openIssues.slice(0, 5);
        return <section className="panel scroll-mt-4" id="issues" aria-label={t("open_issues_label")}>
          <div className="panel-heading"><h2 className="section-label"><PixelIcon name="issue" />{t("my_work")}</h2><Link href="/repos" className="terminal-link flex items-center gap-1">{t("view_all")} <ArrowRight size={14} aria-hidden /></Link></div>
          {visibleIssues.map(issue => <Link key={issue.repo + issue.number} href={`/repos/${issue.repo}/issues/${issue.number}`} className="flex items-center gap-3 border-b border-border px-4 py-3.5 text-[13px] last:border-0 hover:bg-muted sm:px-5"><span className="text-primary">#{issue.number}</span><span className="min-w-0 flex-1">{issue.title}<span className="mt-1 block text-xs text-muted-foreground">{issue.repo} · {issue.author} · <DisplayTime value={issue.updated} /></span></span><span className="flex items-center gap-1 text-xs text-muted-foreground"><MessageSquare size={14} aria-hidden />{issue.comments ?? "—"}</span></Link>)}
          {!visibleIssues.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_open_issues")}</p>}
        </section>;
      }
      case "open-merge-requests": return <HomeMergeRequests items={mergeRequests} />;
      case "activity": return <ActivityStream items={activities} />;
      case "stats": return <HomeStats stats={stats} />;
      default: return null;
    }
  };

  return <>{layout.blocks.map(block => <div key={block} className={block === "welcome" ? "" : "mb-5"}>{renderBlock(block)}</div>)}</>;
}
