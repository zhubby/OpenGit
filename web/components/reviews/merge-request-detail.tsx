/**
 * [INPUT]: 一个只读 MR、其版本快照、评审意见和检查项。
 * [OUTPUT]: 版本切换、diff、评审时间线和合并状态预览。
 * [POS]: P1-A MR 详情原型，不执行合并或评论写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import Link from "next/link";
import { Check, CircleDot, GitBranch, GitCommit, GitMerge, MessageSquare, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import type { CheckState, MergeRequest, MergeVersion } from "@/lib/reviews";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/pixels";

const checkIcon: Record<CheckState, typeof Check> = { PASSING: Check, RUNNING: CircleDot, FAILING: X };

function Diff({ version }: { version: MergeVersion }) {
  return <section className="panel" aria-label={`Diff for version ${version.number}`}>
    <div className="panel-heading">
      <h2 className="section-label"><GitCommit size={16} aria-hidden />Version {version.number} diff</h2>
      <span className="text-xs text-muted-foreground">+{version.additions} −{version.deletions}</span>
    </div>
    <pre className="overflow-x-auto bg-[var(--ink)] p-4 text-xs leading-6 text-[var(--text)]"><code>{version.diff.map((line, index) => {
      const tone = line.startsWith("+") ? "text-primary" : line.startsWith("-") ? "text-[var(--red)]" : line.startsWith("@@") ? "text-[var(--blue)]" : "";
      return <span key={`${line}-${index}`} className={`block ${tone}`}>{line}</span>;
    })}</code></pre>
    <footer className="flex flex-wrap justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
      <span>{version.source} → {version.target}</span><span>ancestor {version.ancestor}</span>
    </footer>
  </section>;
}

export function MergeRequestDetail({ item }: { item: MergeRequest }) {
  const [versionNumber, setVersionNumber] = useState(item.versions[0]?.number ?? 1);
  const version = item.versions.find((entry) => entry.number === versionNumber) ?? item.versions[0];
  return <>
    <Link href={`/repos/${item.repo}/pulls`} className="terminal-link inline-flex items-center gap-2">← All merge requests</Link>
    <div className="my-5">
      <h1 className="text-xl font-semibold leading-snug sm:text-2xl">{item.title} <span className="text-muted-foreground">!{item.number}</span></h1>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="border border-primary px-2 py-1 text-primary">{item.state}</span>
        <span>{item.author} wants to merge <strong className="text-foreground">{item.source}</strong> into <strong className="text-foreground">{item.target}</strong></span>
      </div>
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]">
      <div className="grid min-w-0 gap-5">
        <article className="panel">
          <div className="panel-heading"><h2 className="section-label"><GitMerge size={16} aria-hidden />Summary</h2><span className="text-xs text-muted-foreground">P1 read-only demo</span></div>
          <p className="p-5 text-sm leading-7">{item.description}</p>
          <div className="flex flex-wrap gap-3 border-t border-border px-5 py-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-2"><GitBranch size={14} aria-hidden />{item.source} → {item.target}</span>
            <span className="flex items-center gap-2"><GitCommit size={14} aria-hidden />{version.source}</span>
          </div>
        </article>
        <section className="panel">
          <div className="panel-heading">
            <div className="flex items-center gap-2"><h2 className="section-label"><GitCommit size={16} aria-hidden />Versions</h2><span className="text-xs text-muted-foreground">{item.versions.length} snapshots</span></div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">Compare
              <select aria-label="Select merge request version" className="panel h-9 px-2 text-xs" value={version.number} onChange={(event) => setVersionNumber(Number(event.target.value))}>
                {item.versions.map((entry) => <option key={entry.number} value={entry.number}>v{entry.number} · {entry.source}</option>)}
              </select>
            </label>
          </div>
          <div className="border-b border-border px-5 py-4 text-sm"><strong>{version.summary}</strong><span className="mt-1 block text-xs text-muted-foreground">{version.created}</span></div>
        </section>
        {version && <Diff version={version} />}
        <section className="panel" aria-label="Review history">
          <div className="panel-heading"><h2 className="section-label"><MessageSquare size={16} aria-hidden />Review history</h2><span className="text-xs text-muted-foreground">version-bound decisions</span></div>
          {item.reviews.map((review) => <div key={review.id} className="flex gap-3 border-b border-border p-5 last:border-b-0">
            <Avatar name={review.author} /><div className="min-w-0 text-[13px] leading-6"><p><strong>{review.author}</strong> <span className="ml-2 border border-border px-1.5 py-0.5 text-xs text-primary">{review.decision}</span></p><p className="mt-1">{review.body}</p><p className="mt-1 text-xs text-muted-foreground">v{review.version} · {review.created}</p></div>
          </div>)}
        </section>
      </div>
      <aside className="grid gap-5">
        <section className="panel" aria-label="Merge status"><div className="panel-heading"><h2 className="section-label"><ShieldAlert size={16} aria-hidden />Merge status</h2></div><div className="p-5"><p className="text-primary">READY WITH WARNINGS</p><p className="mt-2 text-xs leading-5 text-muted-foreground">One live check is still running. Merge controls are disabled in this read-only preview.</p></div><Button className="m-4 mt-0 w-[calc(100%-2rem)]" disabled>Merge request</Button></section>
        <section className="panel" aria-label="Checks"><div className="panel-heading"><h2 className="section-label"><Check size={16} aria-hidden />Checks</h2></div>{item.checks.map((check) => { const Icon = checkIcon[check.state]; return <div key={check.name} className="flex items-start gap-3 border-b border-border p-4 last:border-b-0"><Icon size={16} className={check.state === "PASSING" ? "text-primary" : check.state === "FAILING" ? "text-[var(--red)]" : "text-[var(--amber)]"} aria-label={check.state} /><p className="min-w-0 text-xs"><strong className="block">{check.name}</strong><span className="text-muted-foreground">{check.detail}</span></p></div>; })}</section>
      </aside>
    </div>
  </>;
}
