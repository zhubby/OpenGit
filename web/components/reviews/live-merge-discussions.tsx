/**
 * [INPUT]: 真实 MR 的讨论、源快照、当前用户和回读函数。
 * [OUTPUT]: 评论与讨论写入、回执核对和保留已读内容的续页。
 * [POS]: 讨论写入使用稳定幂等键，失败保留输入，不自动重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DisplayTime } from "@/components/localized-data";
import { asFailure, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure } from "@/components/ui/request-failure";
import { createAttempt, receipt, type Attempt } from "@/lib/api/recovery";
import { mergeFetch } from "@/lib/reviews-live/browser";
import { discussionTailCovered, type LiveDiscussion } from "@/lib/reviews-live/projection";
const field = "w-full border border-border bg-background p-2 text-sm";
function mergeComments(previous: LiveDiscussion[], incoming: LiveDiscussion[]) {
  const values = new Map(previous.map(item => [item.id, item]));
  for (const item of incoming) values.set(item.id, item);
  return [...values.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
}

export function LiveMergeDiscussions({ repo, number, api, comments: initialComments, latestComments, commentsNext, commentsMore, head, login, canResolve, canDelete, disabled, refresh }: { repo: string; number: string; api: string; comments: LiveDiscussion[]; latestComments: LiveDiscussion[]; commentsNext: string; commentsMore: boolean; head: string; login: string; canResolve: boolean; canDelete: boolean; disabled: boolean; refresh: () => Promise<void> }) {
  const [comments, setComments] = useState(() => mergeComments(initialComments, latestComments));
  const [after, setAfter] = useState(commentsNext);
  const [more, setMore] = useState(commentsMore);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    const fresh = mergeComments(initialComments, latestComments);
    // 服务端重新读取的首尾页覆盖旧内容。只保留这两页之间已翻过的讨论。
    const tail = latestComments.reduce<bigint | undefined>((min, item) =>
      min === undefined || BigInt(item.id) < min ? BigInt(item.id) : min, undefined);
    setComments(previous => {
      if (!commentsMore || tail === undefined) return fresh;
      const middle = previous.filter(item => BigInt(item.id) > BigInt(commentsNext) && BigInt(item.id) < tail);
      return mergeComments(middle, fresh);
    });
    setAfter(cursor => !commentsMore || BigInt(commentsNext) > BigInt(cursor) ? commentsNext : cursor);
    setMore(commentsMore);
    setPageError(undefined);
  }, [initialComments, latestComments, commentsNext, commentsMore]);
  const t = useTranslations("reviews"); const [body, setBody] = useState(""); const [path, setPath] = useState(""); const [line, setLine] = useState(""); const [replyTo, setReplyTo] = useState(""); const [editingId, setEditingId] = useState(""); const [editingBody, setEditingBody] = useState("");
  const [error, setError] = useState<WriteFailure>();
  const [pageError, setPageError] = useState<WriteFailure>();
  const [readError, setReadError] = useState<WriteFailure>();
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const lock = useRef(false);
  const blocked = disabled || pending || !!error?.uncertain || !!readError;

  async function readBack() {
    try { await refresh(); setReadError(undefined); }
    catch (cause) { setReadError(asFailure(cause)); }
  }

  async function change(input: { id?: string; body: string; resolve?: boolean }, remove = false) {
    if (lock.current || blocked) return;
    lock.current = true; setPending(true); setError(undefined); setSaved(false);
    if (!remove) attempt.current = createAttempt(input, attempt.current);
    let committed = false;
    try {
      if (remove) {
        await mergeFetch(`${api}/comments`, "DELETE", { id: input.id });
        setComments(previous => previous.filter(item => item.id !== input.id));
      } else {
        const result = await mergeFetch<{ comment: LiveDiscussion }>(`${api}/comments`, "POST", input, attempt.current!.key);
        setComments(previous => mergeComments(previous, [result.comment]));
      }
      committed = true;
    } catch (cause) {
      const failure = asFailure(cause, true);
      if (failure.uncertain && !remove && attempt.current) {
        try {
          const result = await receipt(repo, "comment", attempt.current.key);
          committed = result.number === number && !!result.id && (!input.id || input.id === result.id);
        } catch { /* 回执缺失时再读取 MR，不自动重发。 */ }
      }
      if (!committed) setError(failure);
      if (failure.uncertain && !committed) await readBack();
    } finally {
      if (committed) {
        attempt.current = null;
        if (!input.id) { setBody(""); setReplyTo(""); setPath(""); setLine(""); }
        if (input.id && input.id === editingId && input.resolve === undefined) { setEditingId(""); setEditingBody(""); }
        setSaved(true);
        await readBack();
      }
      lock.current = false; setPending(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim()) return;
    await change({ body, ...(replyTo ? { replyTo } : path ? { path, line, oid: head } : {}) });
  }

  async function loadMore() {
    if (lock.current || (pageError?.retryAt ?? 0) > Date.now()) return;
    lock.current = true; setPending(true); setPageError(undefined);
    const id = generation.current;
    try {
      const page = await mergeFetch<{ comments: LiveDiscussion[]; next: string; more: boolean }>(`${api}/comments?${new URLSearchParams({ after, limit: "50" })}`);
      if (id !== generation.current) return;
      setComments(previous => mergeComments(previous, page.comments));
      setAfter(page.next); setMore(page.more);
    } catch (cause) { if (id === generation.current) setPageError(asFailure(cause)); }
    finally { lock.current = false; setPending(false); }
  }
  return <section className="panel" aria-label={t("discussion")}><div className="panel-heading"><h2 className="section-label">{t("discussion")}</h2></div>
    {comments.map(comment => <article key={comment.id} className="grid gap-2 border-b border-border p-4 text-sm" id={`comment-${comment.id}`}><p className="break-all"><strong>{comment.author}</strong> <span className="text-xs text-muted-foreground">#{comment.id} · <DisplayTime value={comment.created} /></span></p>{comment.path && <p className="break-all font-mono text-xs">{comment.path} · {comment.line} · {comment.oid.slice(0, 12)}</p>}{comment.replyTo !== "0" && comment.replyTo && <p className="text-xs text-muted-foreground">{t("replying_to", { id: comment.replyTo })}</p>}{editingId === comment.id ? <div className="grid gap-2"><textarea disabled={pending} aria-label={t("edit_comment_body")} className={field} value={editingBody} onChange={event => setEditingBody(event.target.value)} rows={3} maxLength={6000} /><div className="flex flex-wrap gap-2"><Button size="sm" disabled={blocked || !editingBody.trim()} onClick={() => void change({ id: comment.id, body: editingBody })}>{t("save_comment")}</Button><Button size="sm" variant="ghost" disabled={pending} onClick={() => { setEditingId(""); setEditingBody(""); }}>{t("cancel")}</Button></div></div> : <p className="whitespace-pre-wrap break-words">{comment.body}</p>}<p className="text-xs text-muted-foreground">{comment.outdated && t("outdated")}{comment.resolved && ` · ${t("resolved")}`}</p><div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" disabled={blocked} onClick={() => setReplyTo(comment.id)}>{t("reply")}</Button>{comment.author === login && <Button size="sm" variant="ghost" disabled={blocked} onClick={() => { setEditingId(comment.id); setEditingBody(comment.body); }}>{t("edit_comment")}</Button>}{(comment.path || comment.oid) && (canResolve || comment.author === login) && <Button size="sm" variant="outline" disabled={blocked} onClick={() => void change({ id: comment.id, body: comment.body, resolve: !comment.resolved })}>{comment.resolved ? t("unresolve") : t("resolve")}</Button>}{(comment.author === login || canDelete) && <Button size="sm" variant="ghost" disabled={blocked} onClick={() => void change(comment, true)}>{t("delete_comment")}</Button>}</div></article>)}
    {pageError && <RequestFailure failure={pageError} onRetry={pending ? undefined : loadMore} />}
    {more && !pageError && !discussionTailCovered(after, latestComments) && <div className="p-4"><p className="mb-2 text-xs text-muted-foreground">{t("comments_gap")}</p><Button disabled={pending} onClick={() => void loadMore()}>{t("load_more_comments")}</Button></div>}
    <form onSubmit={send} className="grid gap-3 p-4">{replyTo && <p className="text-xs">{t("replying_to", { id: replyTo })} <Button size="sm" variant="ghost" onClick={() => setReplyTo("")}>{t("cancel")}</Button></p>}
      <label className="grid gap-1 text-xs">{t("comment_body")}<textarea disabled={pending} aria-label={t("comment_body")} className={field} value={body} onChange={event => setBody(event.target.value)} required rows={3} maxLength={6000} /></label>
      {!replyTo && <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_100px]"><label className="grid gap-1 text-xs">{t("inline_path")}<input disabled={pending} className={field} value={path} onChange={event => setPath(event.target.value)} /></label><label className="grid gap-1 text-xs">{t("inline_line")}<input disabled={pending} className={field} value={line} required={Boolean(path)} type="number" min="1" onChange={event => setLine(event.target.value)} /></label></div>}
      {saved && readError && <p role="status" className="text-sm">{t("write_read_failed")}</p>}
      {readError && <RequestFailure failure={readError} onRetry={pending ? undefined : readBack} />}
      {error && <RequestFailure failure={error} />}
      {error?.uncertain && !readError && !pending && <Button variant="outline" onClick={() => setError(undefined)}>{t("check_complete")}</Button>}
      <Button type="submit" disabled={blocked || !body.trim()}>{pending ? t("saving") : t("post_comment")}</Button>
    </form></section>;
}
