/**
 * [INPUT]: 仓库、同会话已上传附件与当前表单锁定状态。
 * [OUTPUT]: 顺序上传、逐个保留成功项、补传明确失败的文件和未确认提示。
 * [POS]: Issue 与评论共用，上传未完成时阻止父表单绑定不完整的附件集合。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { asFailure, csrfToken, readFailure, WriteFailure } from "@/lib/api/browser-write";
import type { IssueAttachment } from "@/lib/issues/attachments";
import { releaseRouteKey } from "@/lib/releases-live/contracts";

type Props = {
  owner: string; repo: string; value: IssueAttachment[]; disabled: boolean;
  onChange: (next: IssueAttachment[]) => void;
  onBlocked: (value: boolean) => void;
  onAccessLost: (failure: WriteFailure) => void;
};

async function upload(path: string, file: File) {
  if (file.size < 1 || file.size > 64 * 1024 * 1024) throw new WriteFailure("invalid", "ATTACHMENT_LIMIT");
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const sha = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const token = await csrfToken();
  const response = await fetch(path, {
    method: "POST", redirect: "error", body: file,
    headers: {
      "x-csrf-token": token, "x-attachment-name-b64url": releaseRouteKey(file.name),
      "x-attachment-size": String(file.size), "x-attachment-sha256": sha,
      "x-attachment-content-type": file.type || "application/octet-stream",
    },
  });
  if (!response.ok) throw await readFailure(response, true);
  const attachment: IssueAttachment = (await response.json()).data.attachment;
  if (!attachment.id || attachment.sha256 !== sha || attachment.size !== String(file.size) || attachment.bound) throw new Error();
  return attachment;
}

export function AttachmentPicker({ owner, repo, value, onChange, disabled, onBlocked, onAccessLost }: Props) {
  const t = useTranslations("issues");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteFailure>();
  const [remaining, setRemaining] = useState<File[]>([]);
  const { waiting } = useRetrySeconds(error?.retryAt);
  const path = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/attachments`;
  async function run(files: File[]) {
    if (!files.length || disabled || pending) return;
    if (value.length + files.length > 16) {
      setError(new WriteFailure("invalid", "ATTACHMENT_COUNT"));
      return;
    }
    setPending(true);
    onBlocked(true);
    setError(undefined);
    let next = value;
    for (let i = 0; i < files.length; ++i) {
      setRemaining(files.slice(i));
      try {
        const attachment = await upload(path, files[i]);
        next = [...next, attachment];
        onChange(next);
      } catch (cause) {
        const failure = asFailure(cause, true);
        setPending(false);
        if (failure.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") {
          setRemaining([]);
          onAccessLost(failure);
        } else setError(failure);
        return;
      }
    }
    setRemaining([]);
    setPending(false);
    onBlocked(false);
  }
  function discard() {
    setRemaining([]);
    setError(undefined);
    onBlocked(false);
  }
  return <div className="grid min-w-0 grid-cols-1 gap-2">
    <label className="inline-flex w-fit max-w-full cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-primary focus-within:outline-2 focus-within:outline-primary">
      <Paperclip aria-hidden size={15} /><span>{t("add_attachment")}</span>
      <input type="file" multiple className="sr-only" disabled={disabled || pending || remaining.length > 0 || value.length === 16}
        onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void run(files); }} />
    </label>
    {value.length > 0 && <ul className="grid min-w-0 grid-cols-1 gap-1">{value.map(item =>
      <li key={item.id} className="flex min-w-0 items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.name} <span className="text-muted-foreground">({item.size} B) · {t(item.bound ? "bound" : "awaiting_binding")}</span></span>
        <Button type="button" variant="ghost" size="icon" className="size-7" disabled={disabled || pending}
          aria-label={t("remove_attachment", { name: item.name })} onClick={() => onChange(value.filter(current => current.id !== item.id))}><X aria-hidden size={14} /></Button>
      </li>)}</ul>}
    {remaining.length > 0 && <p role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {t(pending ? "uploading_attachment" : "remaining_files")} {remaining.map(file => file.name).join(" · ")}
    </p>}
    {error && <RequestFailure failure={error} message={error.code === "ATTACHMENT_LIMIT" ? t("attachment_limit") : error.code === "ATTACHMENT_COUNT" ? t("attachment_count") : undefined} />}
    {!pending && remaining.length > 0 && <div className="flex flex-wrap gap-2">
      {error && !error.uncertain && error.kind !== "invalid" &&
        <Button size="sm" variant="outline" disabled={disabled || waiting} onClick={() => void run(remaining)}>{t("retry_files")}</Button>}
      <Button size="sm" variant="ghost" disabled={disabled} onClick={discard}>{t("discard_files")}</Button>
    </div>}
  </div>;
}
