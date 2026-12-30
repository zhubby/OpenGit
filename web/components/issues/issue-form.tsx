/**
 * [INPUT]: 仓库路径、议题快照、已授权的下拉候选和仓库权限。
 * [OUTPUT]: 共享富文本编辑器的新建和编辑表单、标签管理与可选里程碑和多人指派，创建后跳转到详情，失败保留草稿。
 * [POS]: Issue 写操作客户端，版本冲突由用户刷新确认，创建重试保留幂等键。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryHref } from "@/lib/resource-routes";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { RichTextEditor } from "@/components/rich-text/editor";
import type { IssueMetadata } from "@/lib/issues/metadata";
import type { IssueLabel } from "@/lib/issues/labels";
import { IssueSelect } from "./issue-select";
import { LabelManager } from "./label-manager";
import { AttachmentPicker } from "./attachment-picker";
import type { IssueAttachment } from "@/lib/issues/attachments";
import { Button } from "@/components/ui/button";

export type EditableIssue = { number: string; version: string; title: string; body: string; state: string; labels: string[]; assignees: string[]; milestone: string; attachments?: IssueAttachment[] };
type Action = "content" | "metadata" | "assignees";
const failures = new Set(["request_failed", "edit_conflict", "session_ended", "edit_forbidden", "edit_invalid"]);
const failure = (cause: unknown) => cause instanceof Error && failures.has(cause.message) ? cause.message : "request_failed";
const fieldClass = "mt-2 w-full border border-border bg-background p-3 text-sm focus:border-primary focus:outline-none";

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

type FormProps = Partial<IssueMetadata> & {
  owner: string; repo: string; issue?: EditableIssue; canTriage?: boolean; action?: Action;
};

// 第一次展开时才加载编辑器，收起后保留正文、选区和撤销记录。
export function IssueEditPanel(props: FormProps & { issue: EditableIssue }) {
  const t = useTranslations("issues");
  const [started, setStarted] = useState(false);
  return <section className="panel">
    <details onToggle={event => { if (event.currentTarget.open) setStarted(true); }}>
      <summary className="cursor-pointer p-5 text-sm font-semibold">{t("edit_issue")}</summary>
      {started && <IssueForm {...props} />}
    </details>
  </section>;
}

export function IssueForm({ owner, repo, issue, canTriage = false, action = "content", knownLabels, knownMilestones }: FormProps) {
  const t = useTranslations("issues");
  const router = useRouter();
  const [title, setTitle] = useState(issue?.title ?? "");
  const [body, setBody] = useState(issue?.body ?? "");
  const [labels, setLabels] = useState(issue?.labels ?? []);
  const [assignees, setAssignees] = useState(issue?.assignees ?? []);
  const [milestone, setMilestone] = useState(issue?.milestone ?? "");
  const [attachments, setAttachments] = useState<IssueAttachment[]>(issue?.attachments ?? []);
  const [attachmentsDirty, setAttachmentsDirty] = useState(false);
  const [available, setAvailable] = useState<IssueLabel[]>(knownLabels ?? []);
  useEffect(() => { if (knownLabels) setAvailable(knownLabels); }, [knownLabels]);
  const [version, setVersion] = useState(issue?.version ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const busy = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!issue || busy.current || dirty.current) return;
    setVersion(issue.version); setTitle(issue.title); setBody(issue.body);
    setLabels(issue.labels); setAssignees(issue.assignees); setMilestone(issue.milestone);
    setAttachments(issue.attachments ?? []); setAttachmentsDirty(false);
  }, [issue]);
  const base = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const path = issue ? `${base}/${issue.number}` : base;
  const content = !issue || action === "content";
  const metadata = canTriage && (!issue || action === "metadata");
  const people = canTriage && (!issue || action === "assignees");
  const tooLong = content && new TextEncoder().encode(body).length > 65536;
  const invalid = content && (!title.trim() || tooLong);

  function updateLabels(items: IssueLabel[]) {
    setAvailable(items);
    const remaining = labels.filter(name => items.some(item => item.name === name));
    if (remaining.length !== labels.length) { dirty.current = true; setLabels(remaining); }
    router.refresh();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy.current || invalid || pending) return; busy.current = true; setPending(true); setError("");
    try {
      const input = !issue
        ? { title, body, ...(canTriage ? { labels, assignees, ...(milestone ? { milestone } : {}) } : {}), ...(attachments.length ? { attachmentIds: attachments.map(item => item.id) } : {}) }
        : action === "assignees" ? { version, assignees }
        : action === "metadata" ? { version, labels, milestone }
        : { version, title, body, ...(attachmentsDirty ? { attachmentIds: attachments.map(item => item.id) } : {}) };
      const serialized = JSON.stringify(input);
      if (!attempt.current || attempt.current.body !== serialized) attempt.current = { body: serialized, key: crypto.randomUUID() };
      const data = await issueMutation(path, issue ? "PATCH" : "POST", input, issue ? undefined : attempt.current.key);
      if (!issue) { router.push(`${repositoryHref(owner, repo)}/issues/${data.item.number}`); router.refresh(); }
      else { dirty.current = false; setVersion(data.item.version); setAttachments(data.item.attachments ?? attachments); setAttachmentsDirty(false); attempt.current = null; router.refresh(); }
    } catch (cause) { setError(failure(cause)); }
    finally { setPending(false); busy.current = false; }
  }
  async function reloadVersion() {
    setPending(true);
    try { const response = await fetch(path, { cache: "no-store" }); const payload = await response.json(); if (!response.ok || !payload.data?.item?.version) throw new Error(); setVersion(payload.data.item.version); setError(""); router.refresh(); }
    catch { setError("request_failed"); } finally { setPending(false); }
  }
  return <form onSubmit={submit} className="grid min-w-0 grid-cols-1 gap-5 p-4 sm:p-5"
    aria-label={t(issue ? action === "metadata" ? "edit_metadata" : action === "assignees" ? "edit_assignees" : "edit_issue" : "new_issue")}>
    <div className={content && canTriage && !issue ? "grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]" : "min-w-0"}>
      {content && <div className="grid min-w-0 grid-cols-1 gap-4">
        <label className="text-sm"><span className="flex h-7 items-center">{t("title_field")}</span>
          <input aria-label={t("title_field")} required maxLength={511} value={title} disabled={pending}
            onChange={event => { dirty.current = true; setTitle(event.target.value); }} className={fieldClass} />
        </label>
        <RichTextEditor label={t("description")} value={body} disabled={pending} onChange={value => { dirty.current = true; setBody(value); }} />
        <AttachmentPicker owner={owner} repo={repo} value={attachments} onChange={value => { dirty.current = true; setAttachmentsDirty(true); setAttachments(value); }} disabled={pending} />
        {tooLong && <p role="alert" className="text-sm text-destructive">{t("editor_limit")}</p>}
      </div>}
      {(metadata || people) && <div className="grid min-w-0 grid-cols-1 gap-5">
        {metadata && <>
          <IssueSelect label={t("labels")} placeholder={t("no_labels")} max={64} disabled={pending}
            options={available.map(({ name, color, description }) => ({ value: name, color, description }))}
            selected={labels} onChange={values => { dirty.current = true; setLabels(values); }}
            action={<LabelManager compact owner={owner} repo={repo} labels={available} onChange={updateLabels} />} />
          <IssueSelect label={t("milestone")} placeholder={t("no_milestone")} max={1} single disabled={pending}
            action={<span className="text-xs text-muted-foreground">{t("optional")}</span>} options={knownMilestones}
            selected={milestone ? [milestone] : []} onChange={values => { dirty.current = true; setMilestone(values[0] ?? ""); }} />
        </>}
        {people && <IssueSelect label={t("assignees")} placeholder={t("unassigned")} max={32} disabled={pending}
          peopleUrl={base + "/assignees"} selected={assignees} onChange={values => { dirty.current = true; setAssignees(values); }} />}
      </div>}
    </div>
    {error && <div role="alert" className="text-sm text-destructive"><p>{t(error)}</p>{error === "edit_conflict" && <Button className="mt-3" variant="outline" disabled={pending} onClick={reloadVersion}>{t("reload_version")}</Button>}</div>}
    <div><Button type="submit" disabled={pending || invalid}>{t(pending ? "saving" : issue ? "save_changes" : "create_issue")}</Button></div>
  </form>;
}

export function IssueStateButton({ owner, repo, issue }: { owner: string; repo: string; issue: EditableIssue }) {
  const t = useTranslations("issues"); const router = useRouter(); const [pending, setPending] = useState(false); const [error, setError] = useState("");
  async function toggle() { if (pending) return; setPending(true); setError(""); try { await issueMutation(`/api/repos/${owner}/${repo}/issues/${issue.number}`, "PATCH", { version: issue.version, state: issue.state === "open" ? "closed" : "open" }); router.refresh(); } catch (cause) { setError(failure(cause)); } finally { setPending(false); } }
  return <div className="border-t border-border p-4"><Button size="sm" variant="outline" disabled={pending} onClick={toggle}>{t(issue.state === "open" ? "close_issue" : "reopen_issue")}</Button>{error && <p role="alert" className="mt-3 text-sm text-destructive">{t(error)}{error === "edit_conflict" && <Button className="mt-2" variant="outline" onClick={() => router.refresh()}>{t("reload_current")}</Button>}</p>}</div>;
}
