/**
 * [INPUT]: 已认证 Issue 的首屏评论、后续游标、最新评论快照和当前用户权限。
 * [OUTPUT]: 分页去重、局部重试、回复和讨论变更，未确认的写入按评论 ID 重新读取。
 * [POS]: Issue 讨论客户端，写入由 BFF 和 Rust 核心再次校验授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { CommentForm } from "@/components/comment-form";
import { DisplayTime } from "@/components/localized-data";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import type { IssueComment, IssueCommentPage } from "@/lib/issues/comments";
import { readResource } from "@/lib/api/recovery";

function coversTail(next: string, recent: IssueComment[]) {
  return recent.length > 0 && recent.some(item => BigInt(item.id) <= BigInt(next));
}
function combine(...pages: IssueComment[][]) {
  return [...new Map(pages.flat().map(item => [item.id, item])).values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
}
const empty: IssueComment[] = [];
type Props = {
  owner: string; repo: string; number: string; initial: IssueCommentPage;
  recent?: IssueComment[]; login?: string; canResolve?: boolean; canDelete?: boolean;
};

export function IssueComments({ owner, repo, number, initial, recent = empty, login = "", canResolve = false, canDelete = false }: Props) {
  const t = useTranslations("issues");
  const router = useRouter();
  const [comments, setComments] = useState(() => combine(initial.comments, recent));
  const [next, setNext] = useState(initial.next);
  const [more, setMore] = useState(initial.more && !coversTail(initial.next, recent));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteFailure>();
  const [check, setCheck] = useState("");
  const [loadedThrough, setLoadedThrough] = useState(initial.next);
  const [replyTo, setReplyTo] = useState("");
  const [editing, setEditing] = useState("");
  const [editBody, setEditBody] = useState("");
  const [reviewed, setReviewed] = useState("");
  const { waiting } = useRetrySeconds(error?.retryAt);
  const locked = pending || waiting || !!check;
  const path = `/api/repos/${owner}/${repo}/issues/${number}/comments`;
  useEffect(() => {
    setComments(previous => combine(previous, initial.comments, recent));
    if (BigInt(loadedThrough) <= BigInt(initial.next)) {
      setNext(initial.next);
      setMore(initial.more && !coversTail(initial.next, recent));
    }
  }, [initial, recent, loadedThrough]);

  function clearEdit() {
    setEditing(""); setEditBody(""); setReviewed("");
  }
  function fail(failure: WriteFailure) {
    if (failure.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") {
      clearEdit(); setComments([]); setReplyTo("");
    }
    setError(failure);
  }
  async function loadMore() {
    if (locked) return;
    setPending(true); setError(undefined);
    try {
      const page = await readResource<IssueCommentPage>(path + "?" + new URLSearchParams({ after: next, limit: "50" }));
      if (!Array.isArray(page.comments) || !/^(?:0|[1-9]\d*)$/.test(page.next) ||
          BigInt(page.next) < BigInt(next) || (page.more && BigInt(page.next) <= BigInt(next))) throw new Error();
      setComments(previous => combine(previous, page.comments));
      setNext(page.next); setLoadedThrough(page.next);
      setMore(page.more && !coversTail(page.next, recent));
    } catch (cause) { fail(asFailure(cause)); }
    finally { setPending(false); }
  }
  function replace(id: string, comment?: IssueComment) {
    setComments(previous => combine(previous.filter(item => item.id !== id), comment ? [comment] : []));
    if (!comment && id === replyTo) setReplyTo("");
  }
  async function verify() {
    if (pending || waiting || !check) return;
    setPending(true);
    try {
      const after = String(BigInt(check) - BigInt(1));
      const page = await readResource<IssueCommentPage>(path + "?" + new URLSearchParams({ after, limit: "1" }));
      if (!Array.isArray(page.comments)) throw new Error();
      const comment = page.comments.find(item => item.id === check);
      replace(check, comment);
      if (editing === check) {
        if (!comment || comment.body === editBody.trim()) clearEdit();
        else setReviewed(check);
      }
      setCheck(""); setError(undefined);
      router.refresh();
    } catch (cause) { fail(asFailure(cause)); }
    finally { setPending(false); }
  }
  async function updateComment(comment: IssueComment, body?: Record<string, unknown>) {
    if (locked) return;
    setPending(true); setError(undefined);
    try {
      if (body) {
        const result = await browserWrite<{ comment: IssueComment }>(path, "POST", { id: comment.id, ...body });
        if (result?.comment?.id !== comment.id) throw new Error();
        replace(comment.id, result.comment);
      } else {
        await browserWrite(path + "?id=" + encodeURIComponent(comment.id), "DELETE", undefined);
        replace(comment.id);
      }
      if (editing === comment.id) clearEdit();
      router.refresh();
    } catch (cause) {
      const failure = asFailure(cause, true);
      if (failure.uncertain || failure.kind === "conflict") setCheck(comment.id);
      fail(failure);
    } finally { setPending(false); }
  }
  if (error?.kind === "forbidden" && error.code !== "CSRF_REQUIRED") return <RequestFailure failure={error} />;
  return <section className="panel min-w-0" aria-label={t("comments_label")}>
    <div className="panel-heading">
      <h2 className="section-label">{t("comments_label")}</h2>
      <span className="text-xs text-muted-foreground">{t(more ? "comments_loaded_partial" : "comments_loaded", { count: comments.length })}</span>
    </div>
    {more && recent.length > 0 && <p className="border-b border-border p-4 text-xs text-muted-foreground">{t("comments_recent_gap")}</p>}
    {comments.map(comment => {
      const own = Boolean(login && comment.author === login);
      const resolvable = own || canResolve;
      return <article key={comment.id} id={`comment-${comment.id}`} className="border-b border-border p-5 text-sm [overflow-wrap:anywhere] last:border-0">
        <p className="break-all font-semibold">{comment.author} <span className="text-xs font-normal text-muted-foreground">#{comment.id}
          {comment.created ? <> · <DisplayTime value={comment.created} /></> : null}</span></p>
        {comment.replyTo && comment.replyTo !== "0" && <p className="mt-2 text-xs text-muted-foreground">{t("replying_to", { id: comment.replyTo })}</p>}
        {editing === comment.id ? <div className="mt-2 grid min-w-0 grid-cols-1 gap-2">
          {reviewed === comment.id && <p className="whitespace-pre-wrap border border-border p-2">{comment.body}</p>}
          <textarea aria-label={t("edit_comment_body")} className="w-full border border-border bg-background p-2" disabled={locked}
            rows={4} value={editBody} onChange={event => setEditBody(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={locked || !editBody.trim()} onClick={() => void updateComment(comment, { body: editBody.trim() })}>{t("save_comment")}</Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={clearEdit}>{t("cancel")}</Button>
          </div>
        </div> : <p className="mt-2 whitespace-pre-wrap leading-6">{comment.body}</p>}
        {comment.attachments?.length ? <ul className="mt-3 grid grid-cols-1 gap-1">{comment.attachments.map(file => <li key={file.id}>
          <a className="inline-flex max-w-full items-center gap-2 text-xs text-primary hover:underline"
            href={`/api/repos/${owner}/${repo}/issues/attachments/${encodeURIComponent(file.id)}`} download>
            <Paperclip className="shrink-0" size={13} aria-hidden /><bdi className="min-w-0 [overflow-wrap:anywhere]">{file.name}</bdi>
          </a>
        </li>)}</ul> : null}
        {comment.resolved && <p className="mt-2 text-xs text-muted-foreground">{t("resolved")}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" disabled={locked} onClick={() => setReplyTo(comment.id)}>{t("reply")}</Button>
          {own && <Button size="sm" variant="ghost" disabled={locked || !!editing} onClick={() => { setEditing(comment.id); setEditBody(comment.body); }}>{t("edit_comment")}</Button>}
          {(own || canDelete) && <Button size="sm" variant="ghost" disabled={locked || !!editing} onClick={() => void updateComment(comment)}>{t("delete_comment")}</Button>}
          {resolvable && <Button size="sm" variant="outline" disabled={locked || !!editing} onClick={() => void updateComment(comment, { resolve: !comment.resolved })}>{comment.resolved ? t("unresolve") : t("resolve")}</Button>}
        </div>
      </article>;
    })}
    {error && <RequestFailure failure={error} />}
    {check && <div className="p-4"><Button variant="outline" disabled={pending || waiting} onClick={verify}>{t("check_comment")}</Button></div>}
    {more && <div className="p-4"><Button variant="outline" disabled={locked} onClick={loadMore}>{t(pending ? "loading_comments" : "load_more_comments")}</Button></div>}
    <CommentForm owner={owner} repo={repo} number={number} replyTo={replyTo || undefined} onCancelReply={() => setReplyTo("")}
      onComment={comment => { setComments(previous => combine(previous, [comment])); setReplyTo(""); }} />
  </section>;
}
