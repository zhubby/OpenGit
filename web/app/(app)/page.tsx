/**
 * [INPUT]: 当前账号可见的待办、近期活动、工作项、仓库与贡献统计。
 * [OUTPUT]: 固定双栏个人主页，窄屏按阅读顺序堆叠，仓库、组织和 Issue 卡片直达详情。
 * [POS]: 点击 OpenGit 标志返回的个人主页，不读取账号的历史布局偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { repositoryPath } from "@/lib/resource-routes";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowRight, MessageSquare } from "lucide-react";
import { DisplayTime } from "@/components/localized-data";
import { PixelIcon } from "@/components/pixel-icons";
import { RepoRow } from "@/components/app-shell";
import { NotificationList } from "@/components/notification-list";
import { HomeBanner } from "@/components/home-banner";
import { HomeActivity } from "@/components/home-activity";
import { HomeStats } from "@/components/home-stats";
import { HomeMergeRequests } from "@/components/home-merge-requests";
import { HomeOrganizations } from "@/components/home-organizations";
import { readHomeSummary, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";

export async function generateMetadata() { return { title: (await getTranslations("common"))("home") }; }

export default async function HomePage() {
  const t = await getTranslations("home");
  const remote = webDataMode() === "remote";
  const account = remote ? await currentSession() : null;
  const { repositories, recentRepositories, organizations, pendingNotifications, openIssues, openIssueCount, mergeRequests, activities, stats } = await readHomeSummary();
  const viewAll = <Link href="/explore" className="terminal-link flex items-center gap-1">{t("view_all")} <ArrowRight size={14} aria-hidden /></Link>;

  return <>
    <HomeBanner repoCount={repositories.length} issueCount={openIssueCount} login={account?.login} display={account ? account.display || account.login : undefined} />
    <div className="grid items-start gap-5 min-[960px]:grid-cols-[minmax(0,4fr)_minmax(0,3fr)]">
      <div className="grid min-w-0 gap-5 [overflow-wrap:anywhere]">
        <NotificationList compact compactTitle="pending" items={remote ? undefined : pendingNotifications} maxItems={8} />
        <HomeActivity items={activities} />
        <section className="panel scroll-mt-4" id="issues" aria-label={t("open_issues_label")}>
          <div className="panel-heading">
            <h2 className="section-label"><PixelIcon name="issue" />{t("my_work")}</h2>
            {viewAll}
          </div>
          {openIssues.slice(0, 5).map(issue => (
            <Link key={issue.repo + "/" + issue.number} href={`${repositoryPath(issue.repo)}/issues/${issue.number}`}
              className="flex items-center gap-3 border-b border-border px-4 py-3.5 text-[13px] last:border-0 hover:bg-muted sm:px-5">
              <span className="text-primary">#{issue.number}</span>
              <span className="min-w-0 flex-1">{issue.title}
                <span className="mt-1 block text-xs text-muted-foreground">{issue.repo} · {issue.author} · <DisplayTime value={issue.updated} /></span>
              </span>
              {issue.comments !== null && <span className="flex items-center gap-1 text-xs text-muted-foreground"><MessageSquare size={14} aria-hidden />{issue.comments}</span>}
            </Link>
          ))}
          {!openIssues.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_open_issues")}</p>}
        </section>
        <HomeMergeRequests items={mergeRequests} />
      </div>
      <div className="grid min-w-0 gap-5 [overflow-wrap:anywhere]">
        <section className="panel" id="repositories" aria-label={t("recent_repositories")}>
          <div className="panel-heading">
            <h2 className="section-label"><PixelIcon name="repo" />{t("my_repositories")}</h2>
            {viewAll}
          </div>
          {recentRepositories.map(repo => <RepoRow key={repo.owner + "/" + repo.name} repo={repo} />)}
          {!recentRepositories.length && <p role="status" className="p-5 text-sm text-muted-foreground">{t("no_repositories")}</p>}
        </section>
        <HomeOrganizations organizations={organizations} />
        <HomeStats stats={stats} />
      </div>
    </div>
  </>;
}
