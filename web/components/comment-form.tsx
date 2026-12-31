/**
 * [INPUT]: 当前仓库和 Issue、回复目标、正文与已上传的附件。
 * [OUTPUT]: 对完整请求复用幂等键，响应丢失时只核对回执，成功才清空表单。
 * [POS]: 评论创建入口，撤权或会话失效时停止提交并移除草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { FormEvent, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { AttachmentPicker } from "@/components/issues/attachment-picker";
import { createAttempt, receipt, type Attempt } from "@/lib/api/recovery";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import type { IssueAttachment } from "@/lib/issues/attachments";
import type { IssueComment } from "@/lib/issues/comments";

type Props = { owner: string; repo: string; number: string; replyTo?: string; onCancelReply?: () => void; onComment?: (comment: IssueComment) => void };

export function CommentForm({ owner, repo, number, replyTo, onCancelReply, onComment }: Props) {
  const t = useTranslations("issues");
  const router = useRouter();
  const [body, setBody] = useState("");
  const [error, setError] = useState<WriteFailure>();
  const { waiting } = useRetrySeconds(error?.retryAt);
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [attachments, setAttachments] = useState<IssueAttachment[]>([]);
  const attempt = useRef<Attempt | null>(null);
  const busy = useRef(false);
  const repository = `${owner}/${repo}`;

  function clear() {
    attempt.current = null;
    setBody("");
    setAttachments([]);
    setChecking(false);
    onCancelReply?.();
  }
  function fail(cause: unknown) {
    const failure = asFailure(cause);
    if (failure.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") clear();
    setError(failure);
  }
  async function verify() {
    if (!attempt.current) return;
    setChecking(true);
    try {
      const result = await receipt(repository, "comment", attempt.current.key);
      if (result.number !== number || !result.id) throw new Error();
      clear();
      setError(undefined);
      router.refresh();
    } catch (cause) {
      const failure = asFailure(cause);
      if (failure.status === 404) setChecking(false);
      else fail(failure);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || busy.current || waiting || blocked || checking) return;
    busy.current = true;
    const data = { body: body.trim(), ...(replyTo ? { replyTo } : {}), ...(attachments.length ? { attachmentIds: attachments.map(item => item.id) } : {}) };
    attempt.current = createAttempt({ repository, number, data }, attempt.current);
    setPending(true);
    setError(undefined);
    try {
      const result = await browserWrite<{ comment: IssueComment }>(`/api/repos/${repository}/issues/${number}/comments`, "POST", data, attempt.current.key);
      if (!result?.comment?.id) throw new Error();
      onComment?.(result.comment);
      clear();
      router.refresh();
    } catch (cause) {
      const failure = asFailure(cause, true);
      fail(failure);
      if (failure.uncertain) {
        if (failure.retryAt) setChecking(true);
        else await verify();
      }
    } finally {
      setPending(false);
      busy.current = false;
    }
  }
  if (error?.kind === "forbidden" && error.code !== "CSRF_REQUIRED") return <RequestFailure failure={error} />;
  return <form className="grid min-w-0 grid-cols-1 gap-2 border-t border-border p-4" onSubmit={submit}>
    {replyTo && <div className="flex items-center gap-2 text-xs text-muted-foreground">{t("replying_to", { id: replyTo })}
      {onCancelReply && <Button size="sm" variant="ghost" disabled={pending || checking} onClick={onCancelReply}>{t("cancel")}</Button>}</div>}
    <label htmlFor="issue-comment" className="sr-only">{t("comment_on_issue")}</label>
    <textarea id="issue-comment" value={body} disabled={pending || checking} onChange={event => setBody(event.target.value)} rows={4} maxLength={8192}
      placeholder={t("write_a_comment")} className="w-full resize-y border border-border bg-background p-3 text-sm leading-6 focus:border-primary focus:outline-none" />
    <AttachmentPicker owner={owner} repo={repo} value={attachments} onChange={setAttachments} disabled={pending || checking} onBlocked={setBlocked} onAccessLost={fail} />
    {error && <RequestFailure failure={error} />}
    {checking && !pending && <Button variant="outline" disabled={waiting} onClick={() => void verify()}>{t("check_result")}</Button>}
    <div className="flex justify-end"><Button type="submit" disabled={pending || waiting || blocked || checking || !body.trim()}>
      {pending ? <><LoaderCircle className="motion-safe:animate-spin" aria-hidden />{t("posting")}</> : t("comment")}</Button></div>
  </form>;
}
