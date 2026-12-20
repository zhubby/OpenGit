/**
 * [INPUT]: 仓库路径、Issue 编号与配置的 Web 数据源。
 * [OUTPUT]: 当前语言的Issue 描述、评论与时间线。
 * [POS]: P0 Issue 详情路由。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { DisplayTime, EventAction } from "@/components/localized-data";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Activity, ArrowLeft, FileText, Tags } from "lucide-react";
import { Avatar } from "@/components/pixels";
import { CommentForm } from "@/components/comment-form";
import { Button } from "@/components/ui/button";
import { events } from "@/lib/fixtures";
import { findIssue, issueDescription } from "@/lib/issues";
import { readIssueDetail, webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { number } = await params;
  return { title: (await getTranslations("issues"))("detail_title", {number}) };
}

export default async function IssuePage({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const t = await getTranslations("issues");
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
    <Link href={`/repos/${issue.repo}/issues`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_issues")}</Link>
    <div className="my-5"><h1 className="text-xl leading-snug font-semibold sm:text-2xl">{issue.title} <span className="text-muted-foreground">#{number}</span></h1><div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"><span className={isOpen ? "border border-primary px-2 py-1 text-primary" : "border border-border px-2 py-1"}>{t(issue.state)}</span><span>{t("opened_by", {author: issue.author})} · {t("updated")} <DisplayTime value={issue.updated} /></span></div></div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]"><div className="grid gap-5">
      <article className="panel"><div className="panel-heading"><h2 className="section-label"><FileText size={16} aria-hidden />{t("description")}</h2><span className="text-xs text-muted-foreground">{remote ? "OpenGit" : t("read_only_demo")}</span></div><div className="p-5 text-sm leading-7"><p className="whitespace-pre-wrap">{issue.body}</p></div></article>
      <section className="panel"><div className="panel-heading"><h2 className="section-label">{t("comments_label")}</h2></div>{comments.map(comment => <div key={comment.id} className="border-b border-border p-5 text-sm last:border-0"><p className="font-semibold">{comment.author}</p><p className="mt-2 whitespace-pre-wrap leading-6">{comment.body}</p></div>)}{remote && <CommentForm owner={owner} repo={repo} number={number} />}</section>
      <section className="panel"><div className="panel-heading"><h2 className="section-label"><Activity size={16} aria-hidden />{t("timeline")}</h2><span className="text-[11px] text-muted-foreground">{remote ? "OpenGit" : t("sse_demo")}</span></div>{timeline.map(event => <div key={event.id} className="flex items-center gap-3 p-5 text-[13px]"><Avatar name={event.actor} /><p>{event.actor} <EventAction action={event.action} number={number} /><span className="mt-1 block text-xs text-muted-foreground"><DisplayTime value={event.created} /></span></p></div>)}{!timeline.length && <p className="p-5 text-sm text-muted-foreground">{t("no_recent_activity_on_this_issue")}</p>}</section>
    </div><aside className="panel"><div className="panel-heading"><h2 className="section-label"><Tags size={16} aria-hidden />{t("details")}</h2></div><dl className="grid grid-cols-[auto_1fr] gap-4 p-5 text-[13px]"><dt className="text-muted-foreground">{t("assignee")}</dt><dd className="text-right">{t("unassigned")}</dd><dt className="text-muted-foreground">{t("labels")}</dt><dd className="text-right text-primary">{issue.labels.join(" · ") || t("none")}</dd><dt className="text-muted-foreground">{t("comments_label")}</dt><dd className="text-right">{issue.comments}</dd></dl><div className="flex flex-wrap gap-2 border-t border-border p-4"><Button size="sm" variant="outline" disabled>{isOpen ? t("close_issue") : t("reopen_issue")}</Button></div></aside></div>
  </>;
}
