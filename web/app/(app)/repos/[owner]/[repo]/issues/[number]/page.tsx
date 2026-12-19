/**
 * [INPUT]: Repository path, issue number and configured Web data source.
 * [OUTPUT]: Issue description, comments and timeline.
 * [POS]: P0 Issue detail route.
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { Activity, ArrowLeft, FileText, Tags } from "lucide-react";
import { Avatar } from "@/components/pixels";
import { CommentForm } from "@/components/comment-form";
import { Button } from "@/components/ui/button";
import { events } from "@/lib/fixtures";
import { findIssue, issueDescription } from "@/lib/issues";
import { readIssueDetail, webDataMode } from "@/lib/opengit/data-source";

export default async function IssuePage({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { owner, repo, number } = await params;
  const remote = webDataMode() === "remote";
  let issue: { repo: string; number: number; title: string; state: "OPEN" | "CLOSED"; author: string; updated: string; labels: string[]; comments: number; body?: string } | undefined;
  let timeline: Array<{ id: string; actor: string; action: string; created: string }> = [];
  let comments: Array<{ id: string; author: string; body: string; created?: string }> = [];
  if (remote) {
    try {
      const detail = await readIssueDetail(owner, repo, number);
      const item = detail.item;
      issue = { repo: `${owner}/${repo}`, number: Number(item.number), title: item.title ?? "", state: String(item.state).toUpperCase() === "CLOSED" ? "CLOSED" : "OPEN", author: item.author ?? "", updated: item.updated ?? "", labels: item.labels ?? [], comments: detail.comments.length, body: item.body ?? "" };
      timeline = detail.timeline;
      comments = detail.comments;
    } catch { notFound(); }
  } else {
    const fixture = findIssue(`${owner}/${repo}`, number);
    if (fixture) issue = { ...fixture, body: issueDescription(fixture).body };
    timeline = events.filter(event => event.repo === `${owner}/${repo}` && event.number === number);
  }
  if (!issue) notFound();
  const isOpen = issue.state === "OPEN";
  return <>
    <Link href={`/repos/${issue.repo}/issues`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />All issues</Link>
    <div className="my-5"><h1 className="text-xl leading-snug font-semibold sm:text-2xl">{issue.title} <span className="text-muted-foreground">#{number}</span></h1><div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"><span className={isOpen ? "border border-primary px-2 py-1 text-primary" : "border border-border px-2 py-1"}>{issue.state}</span><span>Opened by {issue.author} · updated {issue.updated}</span></div></div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]"><div className="grid gap-5">
      <article className="panel"><div className="panel-heading"><h2 className="section-label"><FileText size={16} aria-hidden />Description</h2><span className="text-xs text-muted-foreground">{remote ? "OpenGit" : "Read-only demo"}</span></div><div className="p-5 text-sm leading-7"><p className="whitespace-pre-wrap">{issue.body}</p></div></article>
      <section className="panel"><div className="panel-heading"><h2 className="section-label">Comments</h2></div>{comments.map(comment => <div key={comment.id} className="border-b border-border p-5 text-sm last:border-0"><p className="font-semibold">{comment.author}</p><p className="mt-2 whitespace-pre-wrap leading-6">{comment.body}</p></div>)}{remote && <CommentForm owner={owner} repo={repo} number={number} />}</section>
      <section className="panel"><div className="panel-heading"><h2 className="section-label"><Activity size={16} aria-hidden />Timeline</h2><span className="text-[11px] text-muted-foreground">{remote ? "OpenGit" : "SSE · DEMO"}</span></div>{timeline.map(event => <div key={event.id} className="flex items-center gap-3 p-5 text-[13px]"><Avatar name={event.actor} /><p>{event.actor} {event.action}<span className="mt-1 block text-xs text-muted-foreground">{event.created}</span></p></div>)}{!timeline.length && <p className="p-5 text-sm text-muted-foreground">No recent activity on this issue.</p>}</section>
    </div><aside className="panel"><div className="panel-heading"><h2 className="section-label"><Tags size={16} aria-hidden />Details</h2></div><dl className="grid grid-cols-[auto_1fr] gap-4 p-5 text-[13px]"><dt className="text-muted-foreground">Assignee</dt><dd className="text-right">Unassigned</dd><dt className="text-muted-foreground">Labels</dt><dd className="text-right text-primary">{issue.labels.join(" · ") || "None"}</dd><dt className="text-muted-foreground">Comments</dt><dd className="text-right">{issue.comments}</dd></dl><div className="flex flex-wrap gap-2 border-t border-border p-4"><Button size="sm" variant="outline" disabled>{isOpen ? "Close issue" : "Reopen issue"}</Button></div></aside></div>
  </>;
}
