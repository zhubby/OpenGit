/**
 * [INPUT]: 真实 MR 的讨论、源快照、当前用户和回读函数。
 * [OUTPUT]: 普通评论、行内评论、回复与解决状态的安全表单。
 * [POS]: 讨论写入使用稳定幂等键，失败保留输入，不自动重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DisplayTime } from "@/components/localized-data";
import { failureKey, mergeFetch } from "@/lib/reviews-live/browser";
import { discussionTailCovered, type LiveDiscussion } from "@/lib/reviews-live/projection";
const field = "w-full border border-border bg-background p-2 text-sm";
export function LiveMergeDiscussions({ api, comments: initialComments, latestComments, commentsNext, commentsMore, head, login, canResolve, canDelete, disabled, refresh }: { api: string; comments: LiveDiscussion[]; latestComments: LiveDiscussion[]; commentsNext: string; commentsMore: boolean; head: string; login: string; canResolve: boolean; canDelete: boolean; disabled: boolean; refresh: () => Promise<void> }) {
  const [comments, setComments] = useState(() => { const initial = new Map([...initialComments, ...latestComments].map(item => [item.id, item])); return [...initial.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0); }); const [after, setAfter] = useState(commentsNext); const [more, setMore] = useState(commentsMore); const firstCursor = useRef(commentsNext);
  const mergeComments = (previous: LiveDiscussion[], incoming: LiveDiscussion[]) => { const values = new Map(previous.map(item => [item.id, item])); for (const item of incoming) values.set(item.id, item); return [...values.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0); };
  useEffect(() => { setComments(previous => mergeComments(previous, [...initialComments, ...latestComments])); if (BigInt(commentsNext) > BigInt(firstCursor.current)) { firstCursor.current = commentsNext; setAfter(previous => BigInt(commentsNext) > BigInt(previous) ? commentsNext : previous); setMore(commentsMore); } }, [initialComments, latestComments, commentsNext, commentsMore]);
  const t = useTranslations("reviews"); const [body, setBody] = useState(""); const [path, setPath] = useState(""); const [line, setLine] = useState(""); const [replyTo, setReplyTo] = useState(""); const [editingId, setEditingId] = useState(""); const [editingBody, setEditingBody] = useState(""); const [error, setError] = useState(""); const [pending, setPending] = useState(false); const key = useRef<{ value: string; json: string } | null>(null); const lock = useRef(false);
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (lock.current) return; lock.current = true; setPending(true); setError("");
    const input = { body, ...(replyTo ? { replyTo } : path ? { path, line, oid: head } : {}) }; const json = JSON.stringify(input); if (key.current?.json !== json) key.current = { json, value: crypto.randomUUID() };
    try { const result = await mergeFetch<{ comment: LiveDiscussion }>(`${api}/comments`, "POST", input, key.current.value); setComments(previous => mergeComments(previous, [result.comment])); setBody(""); setReplyTo(""); setPath(""); setLine(""); key.current = null; await refresh(); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  async function resolve(comment: LiveDiscussion) {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { const result = await mergeFetch<{ comment: LiveDiscussion }>(`${api}/comments`, "POST", { id: comment.id, body: comment.body, resolve: !comment.resolved }, crypto.randomUUID()); setComments(previous => mergeComments(previous, [result.comment])); await refresh(); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  async function editComment(comment: LiveDiscussion) {
    if (lock.current || !editingBody.trim()) return; lock.current = true; setPending(true); setError("");
    try { const result = await mergeFetch<{ comment: LiveDiscussion }>(`${api}/comments`, "POST", { id: comment.id, body: editingBody }, crypto.randomUUID()); setComments(previous => mergeComments(previous, [result.comment])); setEditingId(""); setEditingBody(""); await refresh(); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  async function removeComment(comment: LiveDiscussion) {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { await mergeFetch(`${api}/comments`, "DELETE", { id: comment.id }); setComments(previous => previous.filter(item => item.id !== comment.id)); await refresh(); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  async function loadMore() {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { const page = await mergeFetch<{ comments: LiveDiscussion[]; next: string; more: boolean }>(`${api}/comments?${new URLSearchParams({ after, limit: "50" })}`); setComments(previous => mergeComments(previous, page.comments)); setAfter(page.next); setMore(page.more); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  return <section className="panel" aria-label={t("discussion")}><div className="panel-heading"><h2 className="section-label">{t("discussion")}</h2></div>
    {comments.map(comment => <article key={comment.id} className="grid gap-2 border-b border-border p-4 text-sm" id={`comment-${comment.id}`}><p className="break-all"><strong>{comment.author}</strong> <span className="text-xs text-muted-foreground">#{comment.id} · <DisplayTime value={comment.created} /></span></p>{comment.path && <p className="break-all font-mono text-xs">{comment.path} · {comment.line} · {comment.oid.slice(0, 12)}</p>}{comment.replyTo !== "0" && comment.replyTo && <p className="text-xs text-muted-foreground">{t("replying_to", { id: comment.replyTo })}</p>}{editingId === comment.id ? <div className="grid gap-2"><textarea aria-label={t("edit_comment_body")} className={field} value={editingBody} onChange={event => setEditingBody(event.target.value)} rows={3} maxLength={6000} /><div className="flex flex-wrap gap-2"><Button size="sm" disabled={disabled || pending || !editingBody.trim()} onClick={() => void editComment(comment)}>{t("save_comment")}</Button><Button size="sm" variant="ghost" disabled={pending} onClick={() => { setEditingId(""); setEditingBody(""); }}>{t("cancel")}</Button></div></div> : <p className="whitespace-pre-wrap break-words">{comment.body}</p>}<p className="text-xs text-muted-foreground">{comment.outdated && t("outdated")}{comment.resolved && ` · ${t("resolved")}`}</p><div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" disabled={disabled || pending} onClick={() => setReplyTo(comment.id)}>{t("reply")}</Button>{comment.author === login && <Button size="sm" variant="ghost" disabled={disabled || pending} onClick={() => { setEditingId(comment.id); setEditingBody(comment.body); }}>{t("edit_comment")}</Button>}{(comment.path || comment.oid) && (canResolve || comment.author === login) && <Button size="sm" variant="outline" disabled={disabled || pending} onClick={() => void resolve(comment)}>{comment.resolved ? t("unresolve") : t("resolve")}</Button>}{(comment.author === login || canDelete) && <Button size="sm" variant="ghost" disabled={disabled || pending} onClick={() => void removeComment(comment)}>{t("delete_comment")}</Button>}</div></article>)}
    {more && !discussionTailCovered(after, latestComments) && <div className="p-4"><p className="mb-2 text-xs text-muted-foreground">{t("comments_gap")}</p><Button disabled={pending} onClick={() => void loadMore()}>{t("load_more_comments")}</Button></div>}
    <form onSubmit={send} className="grid gap-3 p-4">{replyTo && <p className="text-xs">{t("replying_to", { id: replyTo })} <Button size="sm" variant="ghost" onClick={() => setReplyTo("")}>{t("cancel")}</Button></p>}
      <label className="grid gap-1 text-xs">{t("comment_body")}<textarea aria-label={t("comment_body")} className={field} value={body} onChange={event => setBody(event.target.value)} required rows={3} maxLength={6000} /></label>
      {!replyTo && <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_100px]"><label className="grid gap-1 text-xs">{t("inline_path")}<input className={field} value={path} onChange={event => setPath(event.target.value)} /></label><label className="grid gap-1 text-xs">{t("inline_line")}<input className={field} value={line} required={Boolean(path)} type="number" min="1" onChange={event => setLine(event.target.value)} /></label></div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}<Button type="submit" disabled={disabled || pending || !body.trim()}>{pending ? t("saving") : t("post_comment")}</Button>
    </form></section>;
}
