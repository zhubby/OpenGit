/**
 * [INPUT]: 短路径中的仓库 owner、repo、当前数据源及真实 MR 首屏。
 * [OUTPUT]: 当前语言的真实 MR 列表和可续读的队列，向有可写来源的用户提供独立创建页入口，保留只读演示模式。
 * [POS]: P1-A 仓库评审入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { repositoryParams } from "../../route-params";
import { getTranslations } from "next-intl/server";
import { GitMerge } from "lucide-react";
import { MergeRequestList } from "@/components/reviews/merge-request-list";
import { mergeRequestsForRepo } from "@/lib/reviews";
import { readRepositories, webDataMode } from "@/lib/opengit/data-source";
import { readProblem } from "@/lib/opengit/read-failure";
import { mergeSources } from "@/lib/reviews-live/sources";
import { readMergeData, readMergePage } from "@/lib/reviews-live/server";
import type { LiveMergeItem } from "@/lib/reviews-live/projection";
import { LiveMergeList } from "@/components/reviews/live-merge-list";
import { MergeQueuePanel, type QueuePage } from "@/components/reviews/merge-queue-panel";

export async function generateMetadata() {
  const t = await getTranslations("reviews");
  return { title: t("merge_requests_title") };
}

async function Queue({ repo }: { repo: string }) {
  try {
    const queue = await readMergePage<QueuePage>(`/api/repos/${repo}/pulls/queue?limit=50`);
    return <MergeQueuePanel repo={repo} initial={queue} />;
  } catch (error) { return readProblem(error); }
}

async function List({ owner, repo }: { owner: string; repo: string }) {
  const path = `${owner}/${repo}`;
  try {
    const [initial, repositories] = await Promise.all([
      readMergeData<{ items: LiveMergeItem[] }>(`/api/repos/${path}/pulls?limit=50`),
      readRepositories(),
    ]);
    const target = repositories.find(item => item.owner === owner && item.name === repo);
    const canCreate = !!target && mergeSources(target, repositories).length > 0;
    return <LiveMergeList repo={path} initial={initial.items} canCreate={canCreate} />;
  } catch (error) { return readProblem(error); }
}

export default async function PullsPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("reviews");
  const { owner, repo } = await repositoryParams(params);
  const remote = webDataMode() === "remote";
  const path = `${owner}/${repo}`;
  return <>
    <div className="mb-5 flex items-center justify-between gap-3"><div><div className="mb-2 text-xs tracking-widest text-primary">{t("review_queue")}</div><h1 className="font-pixel text-4xl font-semibold">{t("merge_requests_label")}</h1></div><GitMerge className="size-8 text-primary" aria-hidden /></div>
    <p className="mb-5 max-w-2xl text-sm leading-6 text-muted-foreground">{t("review_source_changes_version_bound_decisions_and_checks_before_merg")}</p>
    {remote ? <><List owner={owner} repo={repo} /><div className="mt-5"><Queue repo={path} /></div></> : <MergeRequestList items={mergeRequestsForRepo(path)} />}
  </>;
}
