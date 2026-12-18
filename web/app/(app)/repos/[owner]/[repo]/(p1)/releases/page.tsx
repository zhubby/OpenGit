/**
 * [INPUT]: 仓库 owner、repo 和静态 Release 列表。
 * [OUTPUT]: 只读版本列表与稳定版筛选。
 * [POS]: P1-B 仓库发布入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { Archive } from "lucide-react";
import { ReleaseList } from "@/components/releases/release-list";
import { releasesForRepo } from "@/lib/releases";

export const metadata = { title: "Releases" };

export default async function ReleasesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const { owner, repo } = await params;
  const items = releasesForRepo(`${owner}/${repo}`);
  return <><div className="mb-5 flex items-center justify-between gap-3"><div><div className="mb-2 text-xs tracking-widest text-primary">BUILD ARCHIVE</div><h1 className="font-pixel text-4xl font-semibold">Releases</h1></div><Archive className="size-8 text-primary" aria-hidden /></div><p className="mb-5 max-w-2xl text-sm leading-6 text-muted-foreground">Stable artifacts and development snapshots with verifiable asset summaries.</p><ReleaseList items={items} /></>;
}
