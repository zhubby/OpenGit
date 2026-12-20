/**
 * [INPUT]: 仓库 owner、repo、MR 编号和静态评审数据。
 * [OUTPUT]: 当前语言的页面标题、版本差异、评审历史、检查和合并状态。
 * [POS]: P1-A Merge Request 详情页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { MergeRequestDetail } from "@/components/reviews/merge-request-detail";
import { findMergeRequest } from "@/lib/reviews";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await params;
  const item = findMergeRequest(`${owner}/${repo}`, number);
  if (!item) notFound();
  return { title: (await getTranslations("reviews"))("detail_title", {number: number}) };
}

export default async function PullPage({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await params;
  const item = findMergeRequest(`${owner}/${repo}`, number);
  if (!item) notFound();
  return <MergeRequestDetail item={item} />;
}
