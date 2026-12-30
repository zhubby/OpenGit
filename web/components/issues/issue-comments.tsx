/**
 * [INPUT]: 已认证 Issue 的首屏评论、后续游标、最新评论快照和当前用户权限。
 * [OUTPUT]: 去重分页的评论、回复、编辑、删除及解决状态操作，保留失败输入。
 * [POS]: Issue 讨论客户端，写入由 BFF 和 Rust 核心再次校验授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { CommentForm } from "@/components/comment-form";
import { DisplayTime } from "@/components/localized-data";
import type { IssueComment, IssueCommentPage } from "@/lib/issues/comments";
import { Paperclip } from "lucide-react";
function coversTail(next: string, recent: IssueComment[]) { return recent.length > 0 && recent.some(item => BigInt(item.id) <= BigInt(next)); }
function combine(...pages: IssueComment[][]) { return [...new Map(pages.flat().map(item => [item.id, item])).values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0); }
async function csrfToken() { const response = await fetch("/api/auth/csrf", { cache: "no-store" }); const payload = await response.json().catch(() => null) as { data?: { token?: string } } | null; if (!response.ok || !payload?.data?.token) throw new Error("csrf"); return payload.data.token; }
export function IssueComments({ owner, repo, number, initial, recent = [], login = "", canResolve = false, canDelete = false }: { owner: string; repo: string; number: string; initial: IssueCommentPage; recent?: IssueComment[]; login?: string; canResolve?: boolean; canDelete?: boolean }) {
  const t = useTranslations("issues"); const router = useRouter();
  const [comments, setComments] = useState(() => combine(initial.comments, recent));
  const [next, setNext] = useState(initial.next); const [more, setMore] = useState(initial.more && !coversTail(initial.next, recent));
  const [pending, setPending] = useState(false); const [error, setError] = useState(""); const [loadedThrough, setLoadedThrough] = useState(initial.next);
  const [replyTo, setReplyTo] = useState(""); const [editing, setEditing] = useState<string | null>(null); const [editBody, setEditBody] = useState("");
  useEffect(() => { setComments(previous => combine(previous, initial.comments, recent)); if (BigInt(loadedThrough) <= BigInt(initial.next)) { setNext(initial.next); setMore(initial.more && !coversTail(initial.next, recent)); } }, [initial, recent, loadedThrough]);
  async function loadMore() {
    if (pending) return; setPending(true); setError("");
    try { const response = await fetch(`/api/repos/${owner}/${repo}/issues/${number}/comments?${new URLSearchParams({ after: next, limit: "50" })}`, { cache: "no-store" }); const result = await response.json(); if (!response.ok || !result.data) throw new Error(); const page = result.data as IssueCommentPage; if (!/^(?:0|[1-9]\d*)$/.test(page.next) || BigInt(page.next) < BigInt(next) || (page.more && BigInt(page.next) <= BigInt(next))) throw new Error(); setComments(previous => combine(previous, page.comments)); setNext(page.next); setLoadedThrough(page.next); setMore(page.more && !coversTail(page.next, recent)); }
    catch { setError(t("comments_load_failed")); } finally { setPending(false); }
  }
  async function updateComment(comment: IssueComment, body: Record<string, unknown>, method = "POST") {
    if (pending) return; setPending(true); setError("");
    try { const token = await csrfToken(); const response = await fetch(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(number)}/comments${method === "DELETE" ? `?id=${encodeURIComponent(comment.id)}` : ""}`, { method, headers: { "content-type": "application/json", "x-csrf-token": token }, body: method === "DELETE" ? undefined : JSON.stringify(body) }); const payload = await response.json().catch(() => null) as { data?: { comment?: IssueComment } } | null; if (!response.ok) throw new Error(); if (payload?.data?.comment) setComments(previous => combine(previous.filter(item => item.id !== comment.id), [payload.data!.comment!])); else if (method === "DELETE") setComments(previous => previous.filter(item => item.id !== comment.id)); setEditing(null); setEditBody(""); router.refresh(); }
    catch { setError(t("comment_action_failed")); } finally { setPending(false); }
  }
  return <section className="panel" aria-label={t("comments_label")}><div className="panel-heading"><h2 className="section-label">{t("comments_label")}</h2><span className="text-xs text-muted-foreground">{t(more ? "comments_loaded_partial" : "comments_loaded", { count: comments.length })}</span></div>
    {more && recent.length > 0 && <p className="border-b border-border p-4 text-xs text-muted-foreground">{t("comments_recent_gap")}</p>}
    {comments.map(comment => { const own = Boolean(login && comment.author === login); const resolvable = own || canResolve; return <article key={comment.id} id={`comment-${comment.id}`} className="border-b border-border p-5 text-sm last:border-0"><p className="break-all font-semibold">{comment.author} <span className="font-normal text-xs text-muted-foreground">#{comment.id}{comment.created ? <> · <DisplayTime value={comment.created} /></> : null}</span></p>{comment.replyTo && comment.replyTo !== "0" && <p className="mt-2 text-xs text-muted-foreground">{t("replying_to", { id: comment.replyTo })}</p>}{editing === comment.id ? <div className="mt-2 grid gap-2"><textarea aria-label={t("edit_comment_body")} className="w-full border border-border bg-background p-2" rows={4} value={editBody} onChange={event => setEditBody(event.target.value)} /><div className="flex gap-2"><Button size="sm" disabled={pending || !editBody.trim()} onClick={() => void updateComment(comment, { id: comment.id, body: editBody.trim() })}>{t("save_comment")}</Button><Button size="sm" variant="ghost" disabled={pending} onClick={() => { setEditing(null); setEditBody(""); }}>{t("cancel")}</Button></div></div> : <p className="mt-2 whitespace-pre-wrap break-words leading-6">{comment.body}</p>}{comment.attachments?.length ? <ul className="mt-3 grid gap-1">{comment.attachments.map(file => <li key={file.id}><a className="inline-flex items-center gap-2 text-xs text-primary hover:underline" href={`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/attachments/${encodeURIComponent(file.id)}`} download><Paperclip size={13} aria-hidden />{file.name}</a></li>)}</ul> : null}{comment.resolved && <p className="mt-2 text-xs text-muted-foreground">{t("resolved")}</p>}<div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="ghost" disabled={pending} onClick={() => setReplyTo(comment.id)}>{t("reply")}</Button>{own && <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setEditing(comment.id); setEditBody(comment.body); }}>{t("edit_comment")}</Button>}{(own || canDelete) && <Button size="sm" variant="ghost" disabled={pending} onClick={() => void updateComment(comment, {}, "DELETE")}>{t("delete_comment")}</Button>}{resolvable && <Button size="sm" variant="outline" disabled={pending} onClick={() => void updateComment(comment, { id: comment.id, resolve: !comment.resolved })}>{comment.resolved ? t("unresolve") : t("resolve")}</Button>}</div></article>; })}
    {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
    {more && <div className="p-4"><Button variant="outline" disabled={pending} onClick={loadMore}>{t(pending ? "loading_comments" : "load_more_comments")}</Button></div>}
    <CommentForm owner={owner} repo={repo} number={number} replyTo={replyTo || undefined} onCancelReply={() => setReplyTo("")} onComment={comment => { setComments(previous => combine(previous, [comment])); setReplyTo(""); }} />
  </section>;
}
