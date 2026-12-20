/**
 * [INPUT]: 仓库 owner、repo、MR 编号和当前会话的数据源。
 * [OUTPUT]: 真实 MR 操作闭环或独立演示内容，故障不回退样例。
 * [POS]: P1-A Merge Request 详情页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { MergeRequestDetail } from "@/components/reviews/merge-request-detail";
import { findMergeRequest } from "@/lib/reviews";
import { webDataMode } from "@/lib/opengit/data-source";
import { readMergeData } from "@/lib/reviews-live/server";
import type { LiveMergeDetail } from "@/lib/reviews-live/projection";
import { LiveMergeDetailView } from "@/components/reviews/live-merge-detail";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await params;
  if (webDataMode() !== "remote" && !findMergeRequest(`${owner}/${repo}`, number)) notFound();
  return { title: (await getTranslations("reviews"))("detail_title", {number: number}) };
}

export default async function PullPage({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await params;
  if (webDataMode() === "remote") {
    const data = await readMergeData<LiveMergeDetail>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${encodeURIComponent(number)}`);
    return <LiveMergeDetailView repo={`${owner}/${repo}`} initial={data} />;
  }
  const item = findMergeRequest(`${owner}/${repo}`, number);
  if (!item) notFound();
  return <MergeRequestDetail item={item} />;
}
