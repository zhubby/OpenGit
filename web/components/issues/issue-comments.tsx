/**
 * [INPUT]: 已认证 Issue 的首屏评论、后续游标与可选最新评论快照。
 * [OUTPUT]: 去重且按 int64 顺序排列的评论、显式分页和保留草稿的评论表单。
 * [POS]: Issue 讨论客户端，SSE 刷新保留已加载页面，失败明确提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { CommentForm } from "@/components/comment-form";
import type { IssueComment, IssueCommentPage } from "@/lib/issues/comments";
function coversTail(next: string, recent: IssueComment[]) { return recent.length > 0 && recent.some(item => BigInt(item.id) <= BigInt(next)); }
function combine(...pages: IssueComment[][]) { return [...new Map(pages.flat().map(item => [item.id, item])).values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0); }
export function IssueComments({ owner, repo, number, initial, recent = [] }: { owner: string; repo: string; number: string; initial: IssueCommentPage; recent?: IssueComment[] }) {
  const t = useTranslations("issues");
  const [comments, setComments] = useState(() => combine(initial.comments, recent));
  const [next, setNext] = useState(initial.next); const [more, setMore] = useState(initial.more && !coversTail(initial.next, recent));
  const [pending, setPending] = useState(false); const [error, setError] = useState("");
  const [loadedThrough, setLoadedThrough] = useState(initial.next);
  useEffect(() => {
    setComments(previous => combine(previous, initial.comments, recent));
    // 已加载的后续页保持原续页位置，新快照只补首屏与最新评论。
    if (BigInt(loadedThrough) <= BigInt(initial.next)) { setNext(initial.next); setMore(initial.more && !coversTail(initial.next, recent)); }
  }, [initial, recent, loadedThrough]);
  async function loadMore() {
    if (pending) return; setPending(true); setError("");
    try {
      const response = await fetch(`/api/repos/${owner}/${repo}/issues/${number}/comments?${new URLSearchParams({ after: next, limit: "50" })}`, { cache: "no-store" });
      const result = await response.json(); if (!response.ok || !result.data) throw new Error();
      const page = result.data as IssueCommentPage;
      if (!/^(?:0|[1-9]\d*)$/.test(page.next) || BigInt(page.next) < BigInt(next) || (page.more && BigInt(page.next) <= BigInt(next))) throw new Error();
      setComments(previous => combine(previous, page.comments)); setNext(page.next); setLoadedThrough(page.next); setMore(page.more && !coversTail(page.next, recent));
    } catch { setError(t("comments_load_failed")); } finally { setPending(false); }
  }
  return <section className="panel" aria-label={t("comments_label")}><div className="panel-heading"><h2 className="section-label">{t("comments_label")}</h2><span className="text-xs text-muted-foreground">{t(more ? "comments_loaded_partial" : "comments_loaded", { count: comments.length })}</span></div>
    {more && recent.length > 0 && <p className="border-b border-border p-4 text-xs text-muted-foreground">{t("comments_recent_gap")}</p>}
    {comments.map(comment => <article key={comment.id} id={`comment-${comment.id}`} className="border-b border-border p-5 text-sm last:border-0"><p className="font-semibold">{comment.author}</p><p className="mt-2 whitespace-pre-wrap break-words leading-6">{comment.body}</p></article>)}
    {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}
    {more && <div className="p-4"><Button variant="outline" disabled={pending} onClick={loadMore}>{t(pending ? "loading_comments" : "load_more_comments")}</Button></div>}
    <CommentForm owner={owner} repo={repo} number={number} onComment={comment => setComments(previous => combine(previous, [comment]))} />
  </section>;
}
