/**
 * [INPUT]: 真实 MR 详情、快照、分段评审历史与当前权限。
 * [OUTPUT]: 富文本描述及编辑、版本差异、含撤回状态的评审、讨论和受保护合并的交互及 MR 列表导航。
 * [POS]: 真实评审页面，操作绑定用户已看到的版本与两端提交。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { repositoryPath } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DisplayTime } from "@/components/localized-data";
import { failureKey, mergeFetch } from "@/lib/reviews-live/browser";
import type { LiveHistory, LiveMergeDetail } from "@/lib/reviews-live/projection";
import { LiveMergeDiscussions } from "./live-merge-discussions";
import { RichText } from "@/components/rich-text/content";
import { MergeDescription, mergeContentError } from "./merge-description";
const field = "w-full border border-border bg-background p-2 text-sm";
export function LiveMergeDetailView({ repo, initial }: { repo: string; initial: LiveMergeDetail }) {
  const t = useTranslations("reviews"); const [data, setData] = useState(initial); const [selected, setSelected] = useState(initial.snapshots[0]?.version ?? ""); const [diff, setDiff] = useState<{ diff: string; truncated: boolean } | null>(null); const [diffError, setDiffError] = useState(""); const [history, setHistory] = useState(initial.history); const [pending, setPending] = useState(false); const [error, setError] = useState(""); const lock = useRef(false); const [editing, setEditing] = useState(false); const [title, setTitle] = useState(initial.item.title); const [body, setBody] = useState(initial.item.body); const [reviewBody, setReviewBody] = useState(""); const [verdict, setVerdict] = useState("comment"); const [method, setMethod] = useState("merge"); const [confirmed, setConfirmed] = useState(false); const [sourceHead, setSourceHead] = useState(""); const [preview, setPreview] = useState<{ oid: string; checks: LiveMergeDetail["checks"] } | null>(null);
  const item = data.item; const role = Number(data.role); const canEdit = !data.archived && item.state !== "merged" && (item.author === data.login || role >= 2); const api = `/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}/pulls/${item.number}`; const version = data.snapshots.find(snapshot => snapshot.version === selected); const activeHead = version?.head ?? data.status.head; const currentSnapshot = Boolean(version && version.head === data.status.head && version.base === data.status.base);
  useEffect(() => { setData(initial); setHistory(initial.history); }, [initial]);
  async function refresh() { const next = await mergeFetch<LiveMergeDetail>(api); setData(next); setHistory(next.history); setPreview(null); if (!editing) { setTitle(next.item.title); setBody(next.item.body); } setConfirmed(false); }
  useEffect(() => { if (!selected) return; const controller = new AbortController(); setDiff(null); setDiffError(""); void mergeFetch<{ diff: string; truncated: boolean }>(`${api}/diff?version=${encodeURIComponent(selected)}`, "GET", undefined, undefined, controller.signal).then(setDiff).catch(cause => { if (!controller.signal.aborted) setDiffError(t(failureKey(cause))); }); return () => controller.abort(); }, [api, selected, t]);
  async function action(path: string, method: string, input: unknown, success?: () => void) {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { await mergeFetch(`${api}${path}`, method, input); success?.(); await refresh(); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  async function preparePreview() {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { setPreview(await mergeFetch(`${api}/preview`, "POST", { head: data.status.head, base: data.status.base })); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  const invalidEdit = editing && (!title.trim() || !!mergeContentError(title, body));
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!invalidEdit) await action("", "PATCH", { version: item.version, title, body }, () => setEditing(false));
  }
  async function review(event: FormEvent<HTMLFormElement>) { event.preventDefault(); await action("/reviews", "POST", { head: activeHead, verdict, body: reviewBody }, () => setReviewBody("")); }
  async function moreHistory() {
    if (lock.current) return; lock.current = true; setPending(true); setError("");
    try { const query = new URLSearchParams(history.nextCursor ? { cursor: history.nextCursor, limit: "20" } : { before: history.next, limit: "20" }); const page = await mergeFetch<LiveHistory>(`${api}/history?${query}`); setHistory(previous => ({ ...page, versions: [...previous.versions, ...page.versions] })); } catch (cause) { setError(t(failureKey(cause))); } finally { lock.current = false; setPending(false); }
  }
  return <><Link href={`${repositoryPath(repo)}/pulls`} className="terminal-link">{t("all_merge_requests")}</Link><h1 className="my-5 break-words text-xl font-semibold">{item.title} <span className="text-muted-foreground">!{item.number}</span></h1><p className="mb-5 break-all text-xs text-muted-foreground">{item.author} · {item.head} → {item.base} · {t(["open", "merged", "closed"].includes(item.state) ? item.state.toUpperCase() : "OPEN")} {item.draft && t("draft")}</p>
    {error && <p role="alert" className="mb-4 border border-destructive p-4 text-sm text-destructive">{error}</p>}
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_290px]"><div className="grid min-w-0 gap-5">
      <section className="panel" aria-label={t("summary")}>
        <div className="panel-heading">
          <h2 className="section-label">{t("summary")}</h2>
          {canEdit && <Button size="sm" disabled={pending} onClick={() => setEditing(value => !value)}>{t("edit")}</Button>}
        </div>
        {editing && canEdit ? <form className="grid grid-cols-1 gap-3 p-4" onSubmit={save}>
          <MergeDescription title={title} body={body} pending={pending} onTitle={setTitle} onBody={setBody} />
          <p className="text-xs text-muted-foreground">{t("edit_version", { version: item.version })}</p>
          <Button type="submit" disabled={pending || invalidEdit}>{t("save")}</Button>
        </form> : item.body ? <RichText body={item.body} /> : <p className="p-5 text-sm">{t("empty_description")}</p>}
        {canEdit && <div className="flex flex-wrap gap-2 border-t border-border p-4"><Button size="sm" variant="outline" disabled={pending || (item.state === "closed" && role < 3)} onClick={() => void action("", "PATCH", { version: item.version, state: item.state === "open" ? "closed" : "open" })}>{item.state === "open" ? t("close_mr") : t("reopen_mr")}</Button>{role >= 3 && <Button size="sm" variant="outline" disabled={pending} onClick={() => void action("", "PATCH", { version: item.version, draft: !item.draft })}>{item.draft ? t("mark_ready") : t("mark_draft")}</Button>}</div>}
      </section>
      <section className="panel"><div className="panel-heading"><h2 className="section-label">{t("versions")}</h2><select aria-label={t("select_merge_request_version")} className="min-w-0 max-w-full border border-border bg-background p-2 text-xs" value={selected} onChange={event => { setSelected(event.target.value); setConfirmed(false); }}>{data.snapshots.map(snapshot => <option key={snapshot.version} value={snapshot.version}>v{snapshot.version} · {snapshot.head.slice(0, 12)}</option>)}</select></div>{version && <p className="break-all p-4 font-mono text-xs">{version.head} → {version.base}<br />{t("ancestor")} {version.ancestor}</p>}
        {diffError && <p role="alert" className="p-4 text-destructive">{diffError}</p>}{diff && <div role="region" aria-label={t("version_diff_label", { number: selected })}><pre className="overflow-x-auto bg-[var(--ink)] p-4 text-xs leading-6"><code>{diff.diff}</code></pre>{diff.truncated && <p role="status" className="p-4 text-xs text-[var(--amber)]">{t("diff_truncated")}</p>}</div>}{!selected && <p className="p-4 text-sm text-muted-foreground">{t("no_snapshots")}</p>}
      </section>
      <section className="panel" aria-label={t("review_history")}><div className="panel-heading"><h2 className="section-label">{t("review_history")}</h2></div>{history.versions.map((group, index) => <div key={`${group.snapshot.version}-${index}`} className="border-b border-border p-4"><h3 className="mb-2 font-mono text-xs">v{group.snapshot.version} · {group.snapshot.head.slice(0, 12)}</h3>{group.reviews.map((review, index) => <article key={`${review.reviewer}-${index}`} className="py-2 text-sm"><p><strong>{review.reviewer}</strong> · {t(review.withdrawn ? "APPROVAL_WITHDRAWN" : review.verdict === "approve" ? "APPROVED" : review.verdict === "changes" ? "CHANGES_REQUESTED" : "COMMENTED")}</p><p className="whitespace-pre-wrap break-words">{review.body}</p><p className="text-xs text-muted-foreground"><DisplayTime value={review.created} /></p></article>)}{group.comments.map(comment => <p key={comment.id} className="whitespace-pre-wrap break-words py-1 text-xs">{comment.author} · {comment.path || `#${comment.replyTo}`} · {comment.body}</p>)}</div>)}{(history.nextCursor || history.next !== "0") && <div className="p-4"><Button disabled={pending} onClick={() => void moreHistory()}>{t("load_more_history")}</Button></div>}
        {role >= 3 && item.state === "open" && !item.draft && !data.archived && <form onSubmit={review} className="grid gap-3 p-4"><label className="grid gap-1 text-xs">{t("review_decision")}<select className={field} value={verdict} onChange={event => setVerdict(event.target.value)}><option value="comment">{t("COMMENTED")}</option>{item.author !== data.login && <><option value="approve">{t("APPROVED")}</option><option value="changes">{t("CHANGES_REQUESTED")}</option></>}</select></label><label className="grid gap-1 text-xs">{t("review_body")}<textarea className={field} value={reviewBody} onChange={event => setReviewBody(event.target.value)} maxLength={6000} /></label><p className="break-all text-xs text-muted-foreground">{t("reviewed_head", { head: activeHead })}</p><Button type="submit" disabled={pending || !activeHead}>{t("submit_review")}</Button></form>}
      </section>
      <LiveMergeDiscussions api={api} comments={data.comments} latestComments={data.latestComments} commentsNext={data.commentsNext} commentsMore={data.commentsMore} head={activeHead} login={data.login} canResolve={role >= 3} disabled={data.archived} refresh={refresh} />
    </div><aside className="grid min-w-0 gap-5">
      <section className="panel" aria-label={t("merge_status")}><div className="panel-heading"><h2 className="section-label">{t("merge_status")}</h2></div><div className="grid gap-3 p-4"><p className="text-sm">{data.status.reasons.length ? t("blocked") : t("ready")}</p><ul className="grid gap-2 text-xs text-muted-foreground">{data.status.reasons.map((reason, index) => <li key={index}>{t(`reason_${reason.replaceAll(" ", "_")}`)}</li>)}</ul><p className="text-xs">{t("approval_count", { count: data.status.approvals || "0" })}</p><Button size="sm" variant="outline" disabled={pending} onClick={() => void refresh().catch(cause => setError(t(failureKey(cause))))}>{t("refresh_status")}</Button>
        {role >= 4 && item.state === "open" && <><label className="grid gap-1 text-xs">{t("merge_method")}<select className={field} value={method} onChange={event => { setMethod(event.target.value); setConfirmed(false); }}>{["merge", "squash", "ff", "rebase"].map(value => <option key={value} value={value}>{t(`method_${value}`)}</option>)}</select></label><label className="flex items-start gap-2 text-xs leading-5"><input type="checkbox" className="mt-1" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{t("confirm_merge")}</label><p className="break-all font-mono text-xs text-muted-foreground">{data.status.head.slice(0, 12)} → {data.status.base.slice(0, 12)}</p>{!currentSnapshot && <p className="text-xs text-[var(--amber)]">{t("select_current_snapshot")}</p>}<Button disabled={pending || !confirmed || !currentSnapshot || data.status.reasons.length > 0 || data.archived} onClick={() => void action("/merge", "POST", { head: data.status.head, base: data.status.base, method })}>{t("merge_request")}</Button></>}
      </div></section>
      <section className="panel" aria-label={t("checks")}><div className="panel-heading"><h2 className="section-label">{t("checks")}</h2></div>{data.checks.map((check, index) => <p key={`${check.issuer}-${check.name}-${index}`} className="break-all border-b border-border p-4 text-xs"><strong>{check.name}</strong> · {t(`check_${["queued", "running", "success", "failure", "cancelled"].includes(check.status) ? check.status : "queued"}`)}<span className="mt-1 block font-mono text-muted-foreground">{check.oid.slice(0, 12)}</span></p>)}{!data.checks.length && <p className="p-4 text-xs text-muted-foreground">{t("no_checks")}</p>}</section>
      {role >= 3 && item.state === "open" && !item.draft && !data.archived && <section className="panel grid gap-3 p-4" aria-label={t("merge_preview")}><h2 className="section-label">{t("merge_preview")}</h2><Button disabled={pending} onClick={() => void preparePreview()}>{t("prepare_preview")}</Button>{preview && <><p className="break-all font-mono text-xs">{preview.oid}</p>{preview.checks.map((check, index) => <p key={index} className="break-all text-xs">{check.name} · {t(`check_${["queued", "running", "success", "failure", "cancelled"].includes(check.status) ? check.status : "queued"}`)}</p>)}{!preview.checks.length && <p className="text-xs text-muted-foreground">{t("no_preview_checks")}</p>}</>}</section>}
      {item.head.includes(":") && item.author === data.login && item.state === "open" && !data.archived && <form className="panel grid gap-3 p-4" onSubmit={event => { event.preventDefault(); void action("/refresh", "POST", { version: data.snapshots[0]?.version, head: sourceHead }); }}><h2 className="section-label">{t("refresh_fork")}</h2><label className="grid gap-1 text-xs">{t("source_commit")}<input className={field} required pattern="[0-9a-f]{40}" value={sourceHead} onChange={event => setSourceHead(event.target.value)} /></label><p className="text-xs text-muted-foreground">{t("publish_fork_warning")}</p><Button type="submit" disabled={pending}>{t("publish_snapshot")}</Button></form>}
    </aside></div></>;
}
