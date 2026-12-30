/**
 * [INPUT]: 仓库 Issue 路径与已认证的 Web 会话。
 * [OUTPUT]: 当前语言的评论提交与错误反馈，保留 CSRF 保护和幂等写入。
 * [POS]: P0 Issue 协作表单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { FormEvent, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AttachmentPicker } from "@/components/issues/attachment-picker";
import type { IssueAttachment } from "@/lib/issues/attachments";

type CommentFailureKind = "unable_to_start_a_secure_request" | "session_ended" | "comment_forbidden" | "comment_conflict" | "comment_invalid" | "comment_unavailable" | "comment_failed";
class CommentFailure extends Error {
  constructor(readonly kind: CommentFailureKind) { super(kind); }
}
const failureCode: Record<string, CommentFailureKind> = {
  UNAUTHORIZED: "session_ended", FORBIDDEN: "comment_forbidden", NOT_FOUND: "comment_forbidden",
  CONFLICT: "comment_conflict", PRECONDITION_FAILED: "comment_conflict", BAD_REQUEST: "comment_invalid",
  CSRF_REQUIRED: "unable_to_start_a_secure_request", UPSTREAM_UNAVAILABLE: "comment_unavailable",
};

export function CommentForm({ owner, repo, number, replyTo, onCancelReply, onComment }: { owner: string; repo: string; number: string; replyTo?: string; onCancelReply?: () => void; onComment?: (comment: { id: string; author: string; body: string; replyTo?: string; created?: string; resolved?: boolean; attachments?: IssueAttachment[] }) => void }) {
  const t = useTranslations("issues");
  const router = useRouter();
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [attachments, setAttachments] = useState<IssueAttachment[]>([]);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const busy = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || busy.current) return;
    busy.current = true;
    const text = body.trim();
    if (attempt.current?.body !== text) attempt.current = { body: text, key: crypto.randomUUID() };
    setPending(true);
    setError("");
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const csrfPayload = await csrf.json() as { data?: { token?: string } };
      const token = csrfPayload.data?.token;
      if (!csrf.ok || !token) throw new CommentFailure("unable_to_start_a_secure_request");
      const response = await fetch(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(number)}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": token, "idempotency-key": attempt.current!.key },
        body: JSON.stringify({ body: body.trim(), ...(replyTo ? { replyTo } : {}), ...(attachments.length ? { attachmentIds: attachments.map(item => item.id) } : {}) }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: { code?: string } } | null;
        const code = payload?.error?.code ?? "";
        throw new CommentFailure(Object.hasOwn(failureCode, code) ? failureCode[code] : "comment_failed");
      }
      const payload = await response.json();
      if (payload.data?.comment) onComment?.(payload.data.comment);
      attempt.current = null;
      setBody("");
      setAttachments([]);
      router.refresh();
    } catch (cause) {
      setError(t(cause instanceof CommentFailure ? cause.kind : "comment_failed"));
    } finally {
      setPending(false); busy.current = false;
    }
  }

  return <form className="border-t border-border p-4" onSubmit={submit}>
    {replyTo && <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">Replying to #{replyTo} {onCancelReply && <Button type="button" size="sm" variant="ghost" onClick={onCancelReply}>Cancel</Button>}</div>}
    <label htmlFor="issue-comment" className="sr-only">{t("comment_on_issue")}</label>
    <textarea id="issue-comment" value={body} onChange={(event) => setBody(event.target.value)} rows={4} maxLength={8192} placeholder={t("write_a_comment")} className="w-full resize-y border border-border bg-background p-3 text-sm leading-6 focus:border-primary focus:outline-none" />
    <AttachmentPicker owner={owner} repo={repo} value={attachments} onChange={setAttachments} disabled={pending} />
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    <div className="mt-3 flex justify-end"><Button type="submit" disabled={pending || !body.trim()}>{pending ? <><LoaderCircle className="animate-spin" aria-hidden />{t("posting")}</> : t("comment")}</Button></div>
  </form>;
}
