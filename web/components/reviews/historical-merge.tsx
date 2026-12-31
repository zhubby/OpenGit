/**
 * [INPUT]: 历史 MR、外部作者与按编号续读的评审和讨论。
 * [OUTPUT]: 历史 MR 只读详情、批准撤回标记、按原游标重试和返回 MR 列表的短链接。
 * [POS]: 迁移工作项不发起本地合并资格检查或写操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { repositoryPath } from "@/lib/resource-routes";
import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { RequestFailure } from "@/components/ui/request-failure";
import { asFailure, type WriteFailure } from "@/lib/api/browser-write";
import { Button } from "@/components/ui/button";
import { DisplayTime } from "@/components/localized-data";
import type { decision, LiveDiscussion, LiveMergeItem } from "@/lib/reviews-live/projection";
import { mergeFetch } from "@/lib/reviews-live/browser";

type Decisions = { reviews: ReturnType<typeof decision>[]; next: string; more: boolean };
type Comments = { comments: LiveDiscussion[]; next: string; more: boolean };
export type HistoricalDetail = { item: LiveMergeItem; historical: Decisions; comments: LiveDiscussion[]; commentsNext: string; commentsMore: boolean };

export function HistoricalMerge({ repo, initial }: { repo: string; initial: HistoricalDetail }) {
  const t = useTranslations("reviews");
  const imp = useTranslations("imports");
  const { item } = initial;
  const [reviews, setReviews] = useState(initial.historical);
  const [comments, setComments] = useState({ comments: initial.comments, next: initial.commentsNext, more: initial.commentsMore });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ kind: "comments" | "reviews"; failure: WriteFailure }>();
  async function load(kind: "comments" | "reviews") {
    if (busy || (failed?.failure.retryAt ?? 0) > Date.now()) return;
    setBusy(true); setFailed(undefined);
    const url = `/api/repos/${repo}/pulls/${item.number}/${kind}?after=${kind === "comments" ? comments.next : reviews.next}`;
    try {
      if (kind === "comments") {
        const page = await mergeFetch<Comments>(url);
        setComments({ ...page, comments: [...comments.comments, ...page.comments] });
      } else {
        const page = await mergeFetch<Decisions>(url);
        setReviews({ ...page, reviews: [...reviews.reviews, ...page.reviews] });
      }
    } catch (cause) { setFailed({ kind, failure: asFailure(cause) }); } finally { setBusy(false); }
  }
  if (failed?.failure.kind === "forbidden") return <RequestFailure failure={failed.failure} />;
  return <div className="grid min-w-0 gap-5 text-sm [overflow-wrap:anywhere]">
    <Link href={`${repositoryPath(repo)}/pulls`} className="terminal-link">{t("all_merge_requests")}</Link>
    <h1 className="text-xl"><span>{item.title}</span> <span>!{item.number}</span></h1>
    <p>{item.author} · {item.head} → {item.base} · {t(item.state.toUpperCase())} · <DisplayTime value={item.created} /></p>
    <p className="text-[var(--amber)]">{imp("historical")}</p>
    <p className="panel whitespace-pre-wrap p-5">{item.body}</p>
    {failed && <RequestFailure failure={failed.failure} message={imp("unavailable")} onRetry={() => void load(failed.kind)} />}
    <section className="panel"><h2 className="panel-heading">{t("review_history")}</h2>
      {reviews.reviews.map((review, index) => <article className="border-b border-border p-4" key={index}>
        <p>{review.reviewer} · {review.withdrawn ? t("APPROVAL_WITHDRAWN") : imp(`verdict_${review.verdict}`)} · <DisplayTime value={review.created} /></p>
        <p className="whitespace-pre-wrap">{review.body}</p><code>{review.head}</code>
      </article>)}
      {reviews.more && failed?.kind !== "reviews" && <Button className="m-4" disabled={busy} onClick={() => void load("reviews")}>{t("load_more_history")}</Button>}
    </section>
    <section className="panel"><h2 className="panel-heading">{t("discussion")}</h2>
      {comments.comments.map(comment => <article className="border-b border-border p-4" key={comment.id}>
        <p>{comment.author} · <DisplayTime value={comment.created} /></p><p className="whitespace-pre-wrap">{comment.body}</p>
      </article>)}
      {comments.more && failed?.kind !== "comments" && <Button className="m-4" disabled={busy} onClick={() => void load("comments")}>{t("load_more_comments")}</Button>}
    </section>
  </div>;
}
