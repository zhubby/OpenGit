/**
 * [INPUT]: 仓库短路径、Issue 编号与配置的 Web 数据源。
 * [OUTPUT]: 共享组件清洗后的富文本描述、标签、里程碑、指派、评论与时间线、可换行的附件名及按权限展示的双语操作。
 * [POS]: Issue 详情路由，与 MR 详情共用编号校验。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { repositoryPath } from "@/lib/resource-routes";
import { repositoryParams } from "../../route-params";
import { getTranslations } from "next-intl/server";
import { DisplayTime, EventAction } from "@/components/localized-data";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Activity, ArrowLeft, FileText, Paperclip, Tags } from "lucide-react";
import { Avatar } from "@/components/pixels";
import { RichText } from "@/components/rich-text/content";
import { IssueLabels } from "@/components/issues/issue-labels";
import { issueMetadata, type IssueMetadata } from "@/lib/issues/metadata";
import { IssueComments } from "@/components/issues/issue-comments";
import { currentSession } from "@/lib/auth/session";
import { openGitClient } from "@/lib/opengit/grpc";
import { IssueEditPanel, IssueForm, IssueStateButton, type EditableIssue } from "@/components/issues/issue-form";
import { IssueRelations } from "@/components/issues/issue-relations";
import type { IssueRelation } from "@/lib/issues/comments";
import { Button } from "@/components/ui/button";
import { events } from "@/lib/fixtures";
import { findIssue, issueDescription } from "@/lib/issues";
import { isWorkItemNumber } from "@/lib/work-item-number";
import { readIssueDetail, webDataMode, WebDataSourceError } from "@/lib/opengit/data-source";
import type { IssueAttachment } from "@/lib/issues/attachments";

export async function generateMetadata({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const { number } = await repositoryParams(params);
  return { title: (await getTranslations("issues"))("detail_title", {number}) };
}

export default async function IssuePage({ params }: { params: Promise<{ owner: string; repo: string; number: string }> }) {
  const t = await getTranslations("issues");
  const { owner, repo, number } = await repositoryParams(params);
  if (!isWorkItemNumber(number)) notFound();
  const remote = webDataMode() === "remote";
  let issue: { repo: string; number: string | number; title: string; state: "OPEN" | "CLOSED"; author: string; updated: string; labels: string[]; comments: number; body?: string; assignees?: string[]; attachments?: IssueAttachment[] } | undefined;
  let editable: EditableIssue | undefined;
  let canEdit = false; let canTriage = false; let canResolve = false; let canDelete = false;
  let login = "";
  let commentsNext = "0"; let commentsMore = false; let timelineIncomplete = false;
  let recentComments: Array<{ id: string; author: string; body: string; created?: string }> = [];
  let metadata: IssueMetadata = { knownLabels: [], knownMilestones: [] };
  let timeline: Array<{ id: string; actor: string; action: string; created: string }> = [];
  let comments: Array<{ id: string; author: string; body: string; created?: string }> = [];
  let relations: IssueRelation[] = [];
  if (remote) {
    try {
      const detail = await readIssueDetail(owner, repo, number);
      const item = detail.item;
      issue = { repo: `${owner}/${repo}`, number: item.number, title: item.title ?? "", state: String(item.state).toUpperCase() === "CLOSED" ? "CLOSED" : "OPEN", author: item.author ?? "", updated: item.updated ?? "", labels: item.labels ?? [], comments: detail.comments.length, body: item.body ?? "", assignees: item.assignees?.length ? item.assignees : item.assignee ? [item.assignee] : [], attachments: Array.isArray(item.attachments) ? item.attachments : [] };
      editable = { number: item.number, version: item.version ?? "0", title: item.title ?? "", body: item.body ?? "", state: item.state ?? "open", labels: item.labels ?? [], assignees: issue.assignees ?? [], milestone: item.milestone ?? "", attachments: issue.attachments };
      const session = await currentSession();
      if (session) {
        login = session.login;
        const repository = await openGitClient().getRepository(session.token, { repo: `${owner}/${repo}` });
        canTriage = !repository.archived && BigInt(String(repository.role ?? "0")) >= BigInt(2);
        canResolve = !repository.archived && BigInt(String(repository.role ?? "0")) >= BigInt(3);
        canDelete = !repository.archived && BigInt(String(repository.role ?? "0")) >= BigInt(4);
        canEdit = !repository.archived && (canTriage || session.login === item.author);
        if (canTriage || issue.labels.length) metadata = await issueMetadata(session.token, String(repository.id), editable.milestone);
      }
      timeline = detail.timeline;
      comments = detail.comments; commentsNext = detail.commentsNext ?? "0"; commentsMore = detail.commentsMore === true; recentComments = detail.recentComments ?? []; timelineIncomplete = detail.timelineIncomplete === true;
      relations = detail.relations ?? [];
    } catch (error) { if (error instanceof WebDataSourceError && [401, 403, 404].includes(error.status)) notFound(); throw error; }
  } else {
    const fixture = findIssue(`${owner}/${repo}`, number);
    if (fixture) issue = { ...fixture, comments: fixture.comments ?? 0, body: issueDescription(fixture).body };
    timeline = events.filter(event => event.repo === `${owner}/${repo}` && event.number === number);
  }
  if (!issue) notFound();
  const isOpen = issue.state === "OPEN";
  const loadedComments = new Set([...comments, ...recentComments].map(comment => comment.id)).size;
  const incompleteComments = commentsMore && !recentComments.some(comment => BigInt(comment.id) <= BigInt(commentsNext));
  return <>
    <Link href={`${repositoryPath(issue.repo)}/issues`} className="terminal-link inline-flex items-center gap-2"><ArrowLeft size={14} aria-hidden />{t("all_issues")}</Link>
    <div className="my-5"><h1 className="text-xl leading-snug font-semibold sm:text-2xl">{issue.title} <span className="text-muted-foreground">#{number}</span></h1><div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"><span className={isOpen ? "border border-primary px-2 py-1 text-primary" : "border border-border px-2 py-1"}>{t(issue.state)}</span><span>{t("opened_by", {author: issue.author})} · {t("updated")} <DisplayTime value={issue.updated} /></span></div></div>
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]"><div className="grid min-w-0 grid-cols-1 gap-5">
      <article className="panel"><div className="panel-heading"><h2 className="section-label"><FileText size={16} aria-hidden />{t("description")}</h2><span className="text-xs text-muted-foreground">{remote ? "OpenGit" : t("read_only_demo")}</span></div><RichText body={issue.body ?? ""} />{issue.attachments?.length ? <ul className="grid min-w-0 grid-cols-1 gap-2 border-t border-border p-5">{issue.attachments.map(file => <li key={file.id}><a className="inline-flex max-w-full items-center gap-2 text-xs text-primary hover:underline" href={`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/attachments/${encodeURIComponent(file.id)}`} download><Paperclip className="shrink-0" size={13} aria-hidden /><bdi className="min-w-0 [overflow-wrap:anywhere]">{file.name}</bdi></a></li>)}</ul> : null}</article>
      {remote && editable && canEdit && <IssueEditPanel owner={owner} repo={repo} issue={editable} />}
      {remote ? <IssueComments key={`${owner}/${repo}/${number}`} owner={owner} repo={repo} number={number} initial={{ comments, next: commentsNext, more: commentsMore }} recent={recentComments} login={login} canResolve={canResolve} canDelete={canDelete} /> : <section className="panel"><div className="panel-heading"><h2 className="section-label">{t("comments_label")}</h2></div>{comments.map(comment => <div key={comment.id} className="border-b border-border p-5 text-sm last:border-0"><p className="font-semibold">{comment.author}</p><p className="mt-2 whitespace-pre-wrap leading-6">{comment.body}</p></div>)}</section>}
      <section className="panel"><div className="panel-heading"><h2 className="section-label"><Activity size={16} aria-hidden />{t("timeline")}</h2><span className="text-[11px] text-muted-foreground">{remote ? "OpenGit" : t("sse_demo")}</span></div>{timelineIncomplete && <p className="p-4 text-xs text-muted-foreground">{t("timeline_incomplete")}</p>}{timeline.map(event => <div key={event.id} className="flex items-center gap-3 p-5 text-[13px]"><Avatar name={event.actor} /><p>{event.actor} <EventAction action={event.action} number={number} /><span className="mt-1 block text-xs text-muted-foreground"><DisplayTime value={event.created} /></span></p></div>)}{!timeline.length && <p className="p-5 text-sm text-muted-foreground">{t("no_recent_activity_on_this_issue")}</p>}</section>
    </div>
    <aside className="panel">
      <div className="panel-heading"><h2 className="section-label"><Tags size={16} aria-hidden />{t("details")}</h2></div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-4 p-5 text-[13px]">
        <dt className="text-muted-foreground">{t("assignees")}</dt>
        <dd className="text-right break-all">{issue.assignees?.join(" · ") || t("unassigned")}</dd>
        <dt className="text-muted-foreground">{t("labels")}</dt>
        <dd className="flex flex-wrap justify-end gap-1.5">
          {issue.labels.length ? <IssueLabels names={issue.labels} labels={metadata.knownLabels} /> : t("none")}
        </dd>
        <dt className="text-muted-foreground">{t("milestone")}</dt>
        <dd className="text-right [overflow-wrap:anywhere]">{editable?.milestone || t("no_milestone")}</dd>
        <dt className="text-muted-foreground">{t("comments_label")}</dt>
        <dd className="text-right">{remote ? incompleteComments ? t("comments_partial", { count: loadedComments }) : loadedComments : issue.comments}</dd>
      </dl>
      {remote && editable && canEdit ? <IssueStateButton owner={owner} repo={repo} issue={editable} /> :
        !remote && <div className="flex flex-wrap gap-2 border-t border-border p-4"><Button size="sm" variant="outline" disabled>{isOpen ? t("close_issue") : t("reopen_issue")}</Button></div>}
      {remote && editable && canTriage && <>
        <details className="border-t border-border">
          <summary className="cursor-pointer p-4 text-sm">{t("edit_metadata")}</summary>
          <IssueForm owner={owner} repo={repo} issue={editable} canTriage {...metadata} action="metadata" />
        </details>
        <details className="border-t border-border">
          <summary className="cursor-pointer p-4 text-sm">{t("edit_assignees")}</summary>
          <IssueForm owner={owner} repo={repo} issue={editable} canTriage action="assignees" />
        </details>
      </>}
      {remote && <IssueRelations owner={owner} repo={repo} number={number} initial={relations} canEdit={canTriage} />}
    </aside></div>
  </>;
}
