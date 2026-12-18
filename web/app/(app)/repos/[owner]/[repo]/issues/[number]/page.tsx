/**
 * [INPUT]: 仓库路径、十进制编号、演示 Issue 和对应事件。
 * [OUTPUT]: 状态、说明、复现步骤和同一工作项的时间线。
 * [POS]: Issue 详情路由，未知编号或 MR 进入 404。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { Activity, ArrowLeft, FileText, Tags } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/pixels";
import { events } from "@/lib/fixtures";
import { findIssue, issueDescription } from "@/lib/issues";

export default async function IssuePage({ params }: {
  params: Promise<{ owner: string; repo: string; number: string }>;
}) {
  const { owner, repo, number } = await params;
  const issue = findIssue(owner + "/" + repo, number);
  if (!issue) notFound();
  const copy = issueDescription(issue);
  const timeline = events.filter(event => event.repo === issue.repo && event.number === number);
  const isOpen = issue.state === "OPEN";

  return <>
    <Link href={"/repos/" + issue.repo + "/issues"} className="terminal-link inline-flex items-center gap-2">
      <ArrowLeft size={14} aria-hidden />All issues
    </Link>
    <div className="my-5">
      <h1 className="text-xl leading-snug font-semibold sm:text-2xl">
        {issue.title} <span className="text-muted-foreground">#{number}</span>
      </h1>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className={isOpen ? "border border-primary px-2 py-1 text-primary" : "border border-border px-2 py-1"}>{issue.state}</span>
        <span>Opened by {issue.author} · updated {issue.updated}</span>
      </div>
    </div>

    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]">
      <div className="grid gap-5">
        <article className="panel">
          <div className="panel-heading">
            <h2 className="section-label"><FileText size={16} aria-hidden />Description</h2>
            <span className="text-xs text-muted-foreground">Read-only demo</span>
          </div>
          <div className="p-5 text-sm leading-7">
            <p>{copy.body}</p>
            <h3 className="mt-5 mb-2 text-xs font-semibold text-muted-foreground">Reproduction</h3>
            <p className="bg-background p-3 text-[13px] text-primary">{copy.reproduction}</p>
          </div>
        </article>
        <section className="panel">
          <div className="panel-heading">
            <h2 className="section-label"><Activity size={16} aria-hidden />Timeline</h2>
            <span className="text-[11px] text-muted-foreground">SSE · DEMO</span>
          </div>
          {timeline.map(event => <div key={event.id} className="flex items-center gap-3 p-5 text-[13px]">
            <Avatar name={event.actor} />
            <p>{event.actor} {event.action}<span className="mt-1 block text-xs text-muted-foreground">{event.created}</span></p>
          </div>)}
          {!timeline.length && <p className="p-5 text-sm text-muted-foreground">No recent activity on this issue.</p>}
        </section>
      </div>
      <aside className="panel">
        <div className="panel-heading"><h2 className="section-label"><Tags size={16} aria-hidden />Details</h2></div>
        <dl className="grid grid-cols-[auto_1fr] gap-4 p-5 text-[13px]">
          <dt className="text-muted-foreground">Assignee</dt><dd className="text-right">Unassigned</dd>
          <dt className="text-muted-foreground">Labels</dt><dd className="text-right text-primary">{issue.labels.join(" · ") || "None"}</dd>
          <dt className="text-muted-foreground">Comments</dt><dd className="text-right">{issue.comments}</dd>
        </dl>
        <div className="flex flex-wrap gap-2 border-t border-border p-4">
          <Button size="sm" variant="outline" disabled>Comment</Button>
          <Button size="sm" variant="outline" disabled>{isOpen ? "Close issue" : "Reopen issue"}</Button>
        </div>
      </aside>
    </div>
  </>;
}
