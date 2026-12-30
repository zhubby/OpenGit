/**
 * [INPUT]: Issue 路径与当前待提交附件列表。
 * [OUTPUT]: 有界文件选择、流式上传和可回读的附件摘要。
 * [POS]: Issue 与评论表单共用，上传完成后由外层写入 attachmentIds 原子绑定。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";
import { Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { csrfToken } from "@/lib/auth/browser-csrf";
import type { IssueAttachment } from "@/lib/issues/attachments";

export function AttachmentPicker({ owner, repo, value, onChange, disabled = false }: { owner: string; repo: string; value: IssueAttachment[]; onChange: (next: IssueAttachment[]) => void; disabled?: boolean }) {
  const t = useTranslations("issues");
  const [pending, setPending] = useState(false); const [error, setError] = useState("");
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
    setPending(true); setError("");
    try {
      if (file.size < 1 || file.size > 64 * 1024 * 1024) throw new Error("attachment_limit");
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const sha = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const token = await csrfToken();
      const response = await fetch(`/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/attachments`, { method: "POST", headers: { "x-csrf-token": token, "x-attachment-name": file.name, "x-attachment-size": String(file.size), "x-attachment-sha256": sha, "x-attachment-content-type": file.type || "application/octet-stream" }, body: file });
      const payload = await response.json().catch(() => null); if (!response.ok || !payload?.data?.attachment) throw new Error("attachment_failed");
      onChange([...value, payload.data.attachment as IssueAttachment]);
    } catch (cause) { setError(t(cause instanceof Error && ["attachment_limit", "attachment_failed"].includes(cause.message) ? cause.message : "attachment_failed")); }
    finally { setPending(false); }
  }
  return <div className="grid gap-2">
    <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-primary">
      <Paperclip aria-hidden size={15} /><span>{t("add_attachment")}</span>
      <input type="file" className="sr-only" disabled={disabled || pending} onChange={upload} />
    </label>
    {value.length > 0 && <ul className="grid gap-1">{value.map(item => <li key={item.id} className="flex min-w-0 items-center gap-2 text-xs"><span className="min-w-0 flex-1 truncate">{item.name} <span className="text-muted-foreground">({item.size})</span></span><Button type="button" variant="ghost" size="icon" className="size-7" disabled={disabled || pending} aria-label={t("remove_attachment", { name: item.name })} onClick={() => onChange(value.filter(current => current.id !== item.id))}><X aria-hidden size={14} /></Button></li>)}</ul>}
    {pending && <p role="status" className="text-xs text-muted-foreground">{t("uploading_attachment")}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}
