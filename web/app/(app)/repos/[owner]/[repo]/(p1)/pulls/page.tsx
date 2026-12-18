/**
 * [INPUT]: 仓库 owner、repo 和静态 MR 列表。
 * [OUTPUT]: 只读 Merge Request 列表与状态筛选。
 * [POS]: P1-A 仓库评审入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { GitMerge } from "lucide-react";
import { MergeRequestList } from "@/components/reviews/merge-request-list";
import { mergeRequestsForRepo } from "@/lib/reviews";

export const metadata = { title: "Merge Requests" };

export default async function PullsPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  const items = mergeRequestsForRepo(`${owner}/${repo}`);
  return <>
    <div className="mb-5 flex items-center justify-between gap-3"><div><div className="mb-2 text-xs tracking-widest text-primary">REVIEW QUEUE</div><h1 className="font-pixel text-4xl font-semibold">Merge Requests</h1></div><GitMerge className="size-8 text-primary" aria-hidden /></div>
    <p className="mb-5 max-w-2xl text-sm leading-6 text-muted-foreground">Review source changes, version-bound decisions, and checks before merging into the protected branch.</p>
    <MergeRequestList items={items} />
  </>;
}
