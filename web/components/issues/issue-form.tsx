/**
 * [INPUT]: 仓库路径、可编辑 Issue 快照与真实仓库权限。
 * [OUTPUT]: 新建、内容编辑和受权限约束的元数据表单，创建后跳转到详情，失败保留草稿。
 * [POS]: Issue 写操作客户端，版本冲突由用户刷新确认，创建重试保留幂等键。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryHref } from "@/lib/resource-routes";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export type EditableIssue = { number: string; version: string; title: string; body: string; state: string; labels: string[]; assignees: string[]; milestone: string };
type Action = "content" | "metadata" | "assignees";
const failures = new Set(["request_failed", "edit_conflict", "session_ended", "edit_forbidden", "edit_invalid"]);
const failure = (cause: unknown) => cause instanceof Error && failures.has(cause.message) ? cause.message : "request_failed";
const fieldClass = "mt-2 w-full border border-border bg-background p-3 text-sm focus:border-primary focus:outline-none";
const split = (value: string) => [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))];

export async function issueMutation(path: string, method: string, body: unknown, idempotencyKey?: string) {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  const proof = await csrf.json();
  if (!csrf.ok || !proof.data?.token) throw new Error("request_failed");
  const response = await fetch(path, { method, headers: { "content-type": "application/json", "x-csrf-token": proof.data.token, ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = payload?.error?.code;
    throw new Error(code === "CONFLICT" || code === "PRECONDITION_FAILED" ? "edit_conflict" : code === "UNAUTHORIZED" ? "session_ended" : code === "FORBIDDEN" || code === "NOT_FOUND" ? "edit_forbidden" : code === "BAD_REQUEST" ? "edit_invalid" : "request_failed");
  }
  return payload.data;
}

export function IssueForm({ owner, repo, issue, canTriage = false, action = "content", knownLabels = [], knownMilestones = [] }: { owner: string; repo: string; issue?: EditableIssue; canTriage?: boolean; action?: Action; knownLabels?: string[]; knownMilestones?: string[] }) {
  const t = useTranslations("issues");
  const router = useRouter();
  const [title, setTitle] = useState(issue?.title ?? "");
  const [body, setBody] = useState(issue?.body ?? "");
  const [labels, setLabels] = useState(issue?.labels.join(", ") ?? "");
  const [assignees, setAssignees] = useState(issue?.assignees.join(", ") ?? "");
  const [milestone, setMilestone] = useState(issue?.milestone ?? "");
  const [version, setVersion] = useState(issue?.version ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const busy = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!issue || busy.current || dirty.current) return;
    setVersion(issue.version); setTitle(issue.title); setBody(issue.body);
    setLabels(issue.labels.join(", ")); setAssignees(issue.assignees.join(", ")); setMilestone(issue.milestone);
  }, [issue]);
  const path = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues${issue ? `/${issue.number}` : ""}`;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy.current) return; busy.current = true; setPending(true); setError("");
    try {
      const input = issue ? action === "assignees" ? { version, assignees: split(assignees) } : action === "metadata" ? { version, labels: split(labels), milestone } : { version, title, body } : { title, body, ...(canTriage ? { labels: split(labels), assignees: split(assignees), milestone } : {}) };
      const serialized = JSON.stringify(input);
      if (!attempt.current || attempt.current.body !== serialized) attempt.current = { body: serialized, key: crypto.randomUUID() };
      const data = await issueMutation(path, issue ? "PATCH" : "POST", input, issue ? undefined : attempt.current.key);
      if (!issue) { router.push(`${repositoryHref(owner, repo)}/issues/${data.item.number}`); router.refresh(); }
      else { dirty.current = false; setVersion(data.item.version); attempt.current = null; router.refresh(); }
    } catch (cause) { setError(failure(cause)); }
    finally { setPending(false); busy.current = false; }
  }
  async function reloadVersion() {
    setPending(true);
    try { const response = await fetch(path, { cache: "no-store" }); const payload = await response.json(); if (!response.ok || !payload.data?.item?.version) throw new Error(); setVersion(payload.data.item.version); setError(""); router.refresh(); }
    catch { setError("request_failed"); } finally { setPending(false); }
  }
  return <form onSubmit={submit} className="grid gap-4 p-5" aria-label={t(issue ? action === "metadata" ? "edit_metadata" : action === "assignees" ? "edit_assignees" : "edit_issue" : "new_issue")}>
    {(!issue || action === "content") && <><label className="text-sm">{t("title_field")}<input aria-label={t("title_field")} required maxLength={511} value={title} onChange={event => { dirty.current = true; setTitle(event.target.value); }} className={fieldClass} /></label><label className="text-sm">{t("description")}<textarea aria-label={t("description")} maxLength={65536} rows={6} value={body} onChange={event => { dirty.current = true; setBody(event.target.value); }} className={fieldClass} /></label></>}
    {canTriage && (!issue || action === "metadata") && <><label className="text-sm">{t("labels_comma")}<input aria-label={t("labels_comma")} list={`labels-${action}`} value={labels} onChange={event => { dirty.current = true; setLabels(event.target.value); }} className={fieldClass} /></label><label className="text-sm">{t("milestone")}<input aria-label={t("milestone")} list={`milestones-${action}`} value={milestone} onChange={event => { dirty.current = true; setMilestone(event.target.value); }} className={fieldClass} /></label></>}
    {canTriage && (!issue || action === "assignees") && <label className="text-sm">{t("assignees_comma")}<input aria-label={t("assignees_comma")} value={assignees} onChange={event => { dirty.current = true; setAssignees(event.target.value); }} className={fieldClass} /></label>}
    <datalist id={`labels-${action}`}>{knownLabels.map(label => <option key={label} value={label} />)}</datalist><datalist id={`milestones-${action}`}>{knownMilestones.map(milestone => <option key={milestone} value={milestone} />)}</datalist>
    {error && <div role="alert" className="text-sm text-destructive"><p>{t(error)}</p>{error === "edit_conflict" && <Button className="mt-3" variant="outline" disabled={pending} onClick={reloadVersion}>{t("reload_version")}</Button>}</div>}
    <div><Button type="submit" disabled={pending || ((!issue || action === "content") && !title.trim())}>{t(pending ? "saving" : issue ? "save_changes" : "create_issue")}</Button></div>
  </form>;
}

export function IssueStateButton({ owner, repo, issue }: { owner: string; repo: string; issue: EditableIssue }) {
  const t = useTranslations("issues"); const router = useRouter(); const [pending, setPending] = useState(false); const [error, setError] = useState("");
  async function toggle() { if (pending) return; setPending(true); setError(""); try { await issueMutation(`/api/repos/${owner}/${repo}/issues/${issue.number}`, "PATCH", { version: issue.version, state: issue.state === "open" ? "closed" : "open" }); router.refresh(); } catch (cause) { setError(failure(cause)); } finally { setPending(false); } }
  return <div className="border-t border-border p-4"><Button size="sm" variant="outline" disabled={pending} onClick={toggle}>{t(issue.state === "open" ? "close_issue" : "reopen_issue")}</Button>{error && <p role="alert" className="mt-3 text-sm text-destructive">{t(error)}{error === "edit_conflict" && <Button className="mt-2" variant="outline" onClick={() => router.refresh()}>{t("reload_current")}</Button>}</p>}</div>;
}
