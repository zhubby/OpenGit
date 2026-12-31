/**
 * [INPUT]: 短路径中的仓库 owner、repo、MR 编号和当前会话的数据源。
 * [OUTPUT]: 历史 MR 只读分页，真实 MR 操作闭环或独立演示内容，读取失败局部重试。
 * [POS]: MR 详情页面，在请求 BFF 前对无效工作项编号返回 404。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { repositoryParams } from "../../../route-params";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { MergeRequestDetail } from "@/components/reviews/merge-request-detail";
import { findMergeRequest } from "@/lib/reviews";
import { isWorkItemNumber } from "@/lib/work-item-number";
import { webDataMode } from "@/lib/opengit/data-source";
import { readProblem } from "@/lib/opengit/read-failure";
import { readMergeData } from "@/lib/reviews-live/server";
import { HistoricalMerge, type HistoricalDetail } from "@/components/reviews/historical-merge";
import type { LiveMergeDetail } from "@/lib/reviews-live/projection";
import { LiveMergeDetailView } from "@/components/reviews/live-merge-detail";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await repositoryParams(params);
  if (webDataMode() !== "remote" && !findMergeRequest(`${owner}/${repo}`, number)) notFound();
  return { title: (await getTranslations("reviews"))("detail_title", {number: number}) };
}

export default async function PullPage({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await repositoryParams(params);
  if (!isWorkItemNumber(number)) notFound();
  if (webDataMode() === "remote") {
    try {
      const data = await readMergeData<LiveMergeDetail | HistoricalDetail>(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${encodeURIComponent(number)}`);
      if ("historical" in data) return <HistoricalMerge repo={`${owner}/${repo}`} initial={data} />;
      return <LiveMergeDetailView repo={`${owner}/${repo}`} initial={data} />;
    } catch (error) { return readProblem(error); }
  }
  const item = findMergeRequest(`${owner}/${repo}`, number);
  if (!item) notFound();
  return <MergeRequestDetail item={item} />;
}
