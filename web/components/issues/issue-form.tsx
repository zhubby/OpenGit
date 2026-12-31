/**
 * [INPUT]: 仓库路径、议题快照、已授权的下拉候选和仓库权限。
 * [OUTPUT]: 支持水合前展开的富文本新建和编辑表单、标签管理与可选里程碑和多人指派，创建后跳转到详情，失败保留草稿。
 * [POS]: Issue 写操作客户端，核对创建回执、呈现版本差异并在同一授权下保留草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryHref } from "@/lib/resource-routes";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { RichTextEditor } from "@/components/rich-text/editor";
import type { IssueMetadata } from "@/lib/issues/metadata";
import type { IssueLabel } from "@/lib/issues/labels";
import { IssueSelect } from "./issue-select";
import { LabelManager } from "./label-manager";
import { AttachmentPicker } from "./attachment-picker";
import type { IssueAttachment } from "@/lib/issues/attachments";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { createAttempt, readResource, receipt, type Attempt } from "@/lib/api/recovery";
import { Button } from "@/components/ui/button";

export type EditableIssue = { number: string; version: string; title: string; body: string; state: string; labels: string[]; assignees: string[]; milestone: string; attachments?: IssueAttachment[] };
type Action = "content" | "metadata" | "assignees";
const fieldClass = "mt-2 w-full border border-border bg-background p-3 text-sm focus:border-primary focus:outline-none";

type FormProps = Partial<IssueMetadata> & {
  owner: string; repo: string; issue?: EditableIssue; canTriage?: boolean; action?: Action;
};

// 第一次展开时才加载编辑器，收起后保留正文、选区和撤销记录。
export function IssueEditPanel(props: FormProps & { issue: EditableIssue }) {
  const t = useTranslations("issues");
  const [started, setStarted] = useState(false);
  // 浏览器可能在水合前派发完 toggle，挂载时也要读取原生展开状态。
  const startIfOpen = useCallback((element: HTMLDetailsElement | null) => {
    if (element?.open) setStarted(true);
  }, []);
  return <section className="panel">
    <details ref={startIfOpen} onToggle={event => startIfOpen(event.currentTarget)}>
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
  const [error, setError] = useState<WriteFailure>();
  const { waiting } = useRetrySeconds(error?.retryAt);
  const [latest, setLatest] = useState<EditableIssue>();
  const [blocked, setBlocked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [complete, setComplete] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const busy = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!issue || busy.current || dirty.current || blocked || checking) return;
    setVersion(issue.version); setTitle(issue.title); setBody(issue.body);
    setLabels(issue.labels); setAssignees(issue.assignees); setMilestone(issue.milestone);
    setAttachments(issue.attachments ?? []); setAttachmentsDirty(false);
  }, [issue, blocked, checking]);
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

  function fail(failure: WriteFailure) {
    setError(failure);
    if (failure.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") {
      dirty.current = true;
      setTitle(""); setBody(""); setAttachments([]); setLabels([]); setAssignees([]); setMilestone("");
      attempt.current = null;
      setLatest(undefined);
    }
  }
  function openIssue(number: string) {
    setComplete(true);
    router.push(`${repositoryHref(owner, repo)}/issues/${number}`);
    router.refresh();
  }
  async function verifyCreation() {
    if (!attempt.current) return;
    setChecking(true);
    try {
      const result = await receipt(`${owner}/${repo}`, "create_issue", attempt.current.key);
      if (!result.number) throw new Error();
      openIssue(result.number);
    } catch (cause) {
      const failure = asFailure(cause);
      if (failure.status === 404) setChecking(false);
      else fail(failure);
    }
  }
  async function reloadVersion() {
    if (busy.current) return;
    setPending(true);
    setChecking(true);
    try {
      const { item } = await readResource<{ item: EditableIssue }>(path);
      if (!item?.version || item.number !== issue?.number) throw new Error();
      dirty.current = true;
      setLatest(item);
      setVersion(item.version);
      if (!attachmentsDirty) setAttachments(item.attachments ?? []);
      setError(undefined);
      setChecking(false);
    } catch (cause) { fail(asFailure(cause)); }
    finally { setPending(false); }
  }
  function acceptServerVersion(item: EditableIssue) {
    setTitle(item.title); setBody(item.body); setLabels(item.labels);
    setMilestone(item.milestone); setAssignees(item.assignees);
    setAttachments(item.attachments ?? []); setAttachmentsDirty(false);
    setLatest(undefined); setError(undefined);
  }
  const needsVersion = issue && (error?.kind === "conflict" || error?.uncertain || checking);
  const disabled = pending || waiting || complete || (!issue && checking);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || invalid || disabled || blocked || needsVersion) return;
    busy.current = true; setPending(true); setError(undefined);
    try {
      const input = !issue
        ? { title, body, ...(canTriage ? { labels, assignees, ...(milestone ? { milestone } : {}) } : {}), ...(attachments.length ? { attachmentIds: attachments.map(item => item.id) } : {}) }
        : action === "assignees" ? { version, assignees }
        : action === "metadata" ? { version, labels, milestone }
        : { version, title, body, ...(attachmentsDirty ? { attachmentIds: attachments.map(item => item.id) } : {}) };
      if (!issue) attempt.current = createAttempt(input, attempt.current);
      const { item } = await browserWrite<{ item: EditableIssue }>(path, issue ? "PATCH" : "POST", input, attempt.current?.key);
      if (!item?.number || !item.version) throw new Error();
      if (!issue) openIssue(item.number);
      else {
        dirty.current = false;
        setVersion(item.version); setAttachments(item.attachments ?? attachments);
        setAttachmentsDirty(false); setLatest(undefined);
        router.refresh();
      }
    } catch (cause) {
      const failure = asFailure(cause, true);
      fail(failure);
      if (!issue && failure.uncertain) {
        if (failure.retryAt) setChecking(true);
        else await verifyCreation();
      }
    } finally { setPending(false); busy.current = false; }
  }
  if (error?.kind === "forbidden" && error.code !== "CSRF_REQUIRED") return <RequestFailure failure={error} />;
  return <form onSubmit={submit} className="grid min-w-0 grid-cols-1 gap-5 p-4 sm:p-5"
    aria-label={t(issue ? action === "metadata" ? "edit_metadata" : action === "assignees" ? "edit_assignees" : "edit_issue" : "new_issue")}>
    <div className={content && canTriage && !issue ? "grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]" : "min-w-0"}>
      {content && <div className="grid min-w-0 grid-cols-1 gap-4">
        <label className="text-sm"><span className="flex h-7 items-center">{t("title_field")}</span>
          <input aria-label={t("title_field")} required maxLength={511} value={title} disabled={disabled}
            onChange={event => { dirty.current = true; setTitle(event.target.value); }} className={fieldClass} />
        </label>
        <RichTextEditor label={t("description")} value={body} disabled={disabled} onChange={value => { dirty.current = true; setBody(value); }} />
        <AttachmentPicker onBlocked={setBlocked} onAccessLost={fail} owner={owner} repo={repo} value={attachments} onChange={value => { dirty.current = true; setAttachmentsDirty(true); setAttachments(value); }} disabled={disabled} />
        {tooLong && <p role="alert" className="text-sm text-destructive">{t("editor_limit")}</p>}
      </div>}
      {(metadata || people) && <div className="grid min-w-0 grid-cols-1 gap-5">
        {metadata && <>
          <IssueSelect label={t("labels")} placeholder={t("no_labels")} max={64} disabled={disabled}
            options={available.map(({ name, color, description }) => ({ value: name, color, description }))}
            selected={labels} onChange={values => { dirty.current = true; setLabels(values); }}
            action={<LabelManager compact owner={owner} repo={repo} labels={available} onChange={updateLabels} />} />
          <IssueSelect label={t("milestone")} placeholder={t("no_milestone")} max={1} single disabled={disabled}
            action={<span className="text-xs text-muted-foreground">{t("optional")}</span>} options={knownMilestones}
            selected={milestone ? [milestone] : []} onChange={values => { dirty.current = true; setMilestone(values[0] ?? ""); }} />
        </>}
        {people && <IssueSelect label={t("assignees")} placeholder={t("unassigned")} max={32} disabled={disabled}
          peopleUrl={base + "/assignees"} selected={assignees} onChange={values => { dirty.current = true; setAssignees(values); }} />}
      </div>}
    </div>
    {error && <RequestFailure failure={error} message={error.kind === "conflict" && issue ? t("edit_conflict") :
      error.kind === "invalid" ? t("edit_invalid") : error.uncertain ? t("draft_preserved") : undefined} />}
    {needsVersion && <Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={pending || blocked || waiting} onClick={reloadVersion}>{t("reload_version")}</Button>}
    {!issue && checking && !pending && !complete && <Button variant="outline" disabled={waiting} onClick={() => void verifyCreation()}>{t("check_result")}</Button>}
    {latest && <section className="grid min-w-0 grid-cols-1 gap-2 border border-border p-3 text-xs [overflow-wrap:anywhere]" aria-live="polite">
      <h3 className="font-semibold">{t("current_version", { version: latest.version })}</h3>
      {content && <><p>{latest.title}</p><pre className="max-h-60 overflow-auto whitespace-pre-wrap">{latest.body}</pre>
        {latest.attachments?.map(file => <span key={file.id}>{file.name} · {file.sha256}</span>)}</>}
      {metadata && <><p>{t("labels")} · {latest.labels.join(", ") || t("none")}</p>
        <p>{t("milestone")} · {latest.milestone || t("no_milestone")}</p></>}
      {people && <p>{t("assignees")} · {latest.assignees.join(", ") || t("unassigned")}</p>}
      <Button variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={disabled || blocked} onClick={() => acceptServerVersion(latest)}>{t("use_server")}</Button>
    </section>}
    <div><Button type="submit" disabled={disabled || invalid || blocked || !!needsVersion}>{t(pending ? "saving" : issue ? "save_changes" : "create_issue")}</Button></div>
  </form>;
}

export function IssueStateButton({ owner, repo, issue }: { owner: string; repo: string; issue: EditableIssue }) {
  const t = useTranslations("issues");
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteFailure>();
  const [saved, setSaved] = useState("");
  const { waiting } = useRetrySeconds(error?.retryAt);
  async function toggle() {
    if (pending || waiting || error?.uncertain) return;
    setPending(true); setError(undefined);
    try {
      await browserWrite(`/api/repos/${owner}/${repo}/issues/${issue.number}`, "PATCH", { version: issue.version, state: issue.state === "open" ? "closed" : "open" });
      setSaved(issue.version);
      router.refresh();
    } catch (cause) { setError(asFailure(cause, true)); }
    finally { setPending(false); }
  }
  const needsReview = error && (error.kind === "conflict" || error.uncertain);
  return <div className="grid min-w-0 grid-cols-1 gap-2 border-t border-border p-4">
    <Button size="sm" variant="outline" disabled={pending || waiting || saved === issue.version || !!needsReview || error?.kind === "forbidden"} onClick={toggle}>{t(issue.state === "open" ? "close_issue" : "reopen_issue")}</Button>
    {error && <RequestFailure failure={error} />}
    {needsReview && <Button variant="outline" disabled={waiting} onClick={() => location.reload()}>{t("reload_current")}</Button>}
  </div>;
}
