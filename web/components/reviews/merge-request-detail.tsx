/**
 * [INPUT]: 一个只读 MR、其版本快照、评审意见和检查项。
 * [OUTPUT]: 富文本描述、版本切换、diff、评审时间线、合并预览和 MR 列表短链接。
 * [POS]: P1-A MR 详情原型，不执行合并或评论写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { repositoryPath } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { Check, CircleDot, GitBranch, GitCommit, GitMerge, MessageSquare, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import type { CheckState, MergeRequest, MergeVersion } from "@/lib/reviews";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/pixels";
import { RichText } from "@/components/rich-text/content";

function CheckDetail({ value }: { value: string }) {
  const t = useTranslations("reviews");
  const tests = /^(\d+) tests · (\d+)s$/.exec(value);
  if (tests) return <>{t("check_tests_duration", {count: Number(tests[1]), seconds: Number(tests[2])})}</>;
  const protocol = /^OpenGit (.+) · (\d+)s$/.exec(value);
  if (protocol) return <>{t("check_protocol_duration", {version: protocol[1], seconds: Number(protocol[2])})}</>;
  return <>{value === "waiting for a live stream" ? t("check_waiting_stream") : value}</>;
}

const checkIcon: Record<CheckState, typeof Check> = { PASSING: Check, RUNNING: CircleDot, FAILING: X };

function Diff({ version }: { version: MergeVersion }) {
  const t = useTranslations("reviews");
  return <section className="panel min-w-0 max-w-full overflow-hidden" aria-label={t("version_diff_label", {number: version.number})}>
    <div className="panel-heading">
      <h2 className="section-label"><GitCommit size={16} aria-hidden />{t("version_diff", {number: version.number})}</h2>
      <span className="text-xs text-muted-foreground">+{version.additions} −{version.deletions}</span>
    </div>
    <pre className="min-w-0 max-w-full overflow-x-auto bg-[var(--ink)] p-4 text-xs leading-6 text-[var(--text)]"><code className="block w-max min-w-full">{version.diff.map((line, index) => {
      const tone = line.startsWith("+") ? "text-primary" : line.startsWith("-") ? "text-[var(--red)]" : line.startsWith("@@") ? "text-[var(--blue)]" : "";
      return <span key={`${line}-${index}`} className={`block ${tone}`}>{line}</span>;
    })}</code></pre>
    <footer className="flex flex-wrap justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
      <span>{version.source} → {version.target}</span><span>{t("ancestor")} {version.ancestor}</span>
    </footer>
  </section>;
}

export function MergeRequestDetail({ item }: { item: MergeRequest }) {
  const t = useTranslations("reviews");
  const [versionNumber, setVersionNumber] = useState(item.versions[0]?.number ?? 1);
  const version = item.versions.find((entry) => entry.number === versionNumber) ?? item.versions[0];
  return <>
    <Link href={`${repositoryPath(item.repo)}/pulls`} className="terminal-link inline-flex items-center gap-2">{t("all_merge_requests")}</Link>
    <div className="my-5">
      <h1 className="text-xl font-semibold leading-snug sm:text-2xl">{item.title} <span className="text-muted-foreground">!{item.number}</span></h1>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="border border-primary px-2 py-1 text-primary">{t(item.state)}</span>
        <span>{t("merge_intent", {author: item.author, source: item.source, target: item.target})}</span>
      </div>
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]">
      <div className="grid min-w-0 gap-5">
        <article className="panel">
          <div className="panel-heading"><h2 className="section-label"><GitMerge size={16} aria-hidden />{t("summary")}</h2><span className="text-xs text-muted-foreground">{t("p1_read_only_demo")}</span></div>
          <RichText body={item.description} />
          <div className="flex flex-wrap gap-3 border-t border-border px-5 py-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-2"><GitBranch size={14} aria-hidden />{item.source} → {item.target}</span>
            <span className="flex items-center gap-2"><GitCommit size={14} aria-hidden />{version.source}</span>
          </div>
        </article>
        <section className="panel">
          <div className="panel-heading">
            <div className="flex items-center gap-2"><h2 className="section-label"><GitCommit size={16} aria-hidden />{t("versions")}</h2><span className="text-xs text-muted-foreground">{t("snapshots", {count: item.versions.length})}</span></div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">{t("compare")}
              <select aria-label={t("select_merge_request_version")} className="panel h-9 px-2 text-xs" value={version.number} onChange={(event) => setVersionNumber(Number(event.target.value))}>
                {item.versions.map((entry) => <option key={entry.number} value={entry.number}>v{entry.number} · {entry.source}</option>)}
              </select>
            </label>
          </div>
          <div className="border-b border-border px-5 py-4 text-sm"><strong>{version.summary}</strong><span className="mt-1 block text-xs text-muted-foreground"><DisplayTime value={version.created} /></span></div>
        </section>
        {version && <Diff version={version} />}
        <section className="panel" aria-label={t("review_history")}>
          <div className="panel-heading"><h2 className="section-label"><MessageSquare size={16} aria-hidden />{t("review_history")}</h2><span className="text-xs text-muted-foreground">{t("version_bound_decisions")}</span></div>
          {item.reviews.map((review) => <div key={review.id} className="flex gap-3 border-b border-border p-5 last:border-b-0">
            <Avatar name={review.author} /><div className="min-w-0 text-[13px] leading-6"><p><strong>{review.author}</strong> <span className="ml-2 border border-border px-1.5 py-0.5 text-xs text-primary">{t(review.decision)}</span></p><p className="mt-1">{review.body}</p><p className="mt-1 text-xs text-muted-foreground">v{review.version} · <DisplayTime value={review.created} /></p></div>
          </div>)}
        </section>
      </div>
      <aside className="grid gap-5">
        <section className="panel" aria-label={t("merge_status")}><div className="panel-heading"><h2 className="section-label"><ShieldAlert size={16} aria-hidden />{t("merge_status")}</h2></div><div className="p-5"><p className="text-primary">{t("ready_with_warnings")}</p><p className="mt-2 text-xs leading-5 text-muted-foreground">{t("one_live_check_is_still_running_merge_controls_are_disabled_in_this_")}</p></div><Button className="m-4 mt-0 w-[calc(100%-2rem)]" disabled>{t("merge_request")}</Button></section>
        <section className="panel" aria-label={t("checks")}><div className="panel-heading"><h2 className="section-label"><Check size={16} aria-hidden />{t("checks")}</h2></div>{item.checks.map((check) => { const Icon = checkIcon[check.state]; return <div key={check.name} className="flex items-start gap-3 border-b border-border p-4 last:border-b-0"><Icon size={16} className={check.state === "PASSING" ? "text-primary" : check.state === "FAILING" ? "text-[var(--red)]" : "text-[var(--amber)]"} aria-label={t(check.state)} /><p className="min-w-0 text-xs"><strong className="block">{check.name}</strong><span className="text-muted-foreground"><CheckDetail value={check.detail} /></span></p></div>; })}</section>
      </aside>
    </div>
  </>;
}
