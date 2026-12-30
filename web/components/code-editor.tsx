/**
 * [INPUT]: 当前文件、仓库路径、分支和 expected revision。
 * [OUTPUT]: 在线新建、编辑、删除、重命名和上传提交表单，提交前展示简单 diff。
 * [POS]: 代码页写入客户端，BFF 负责 CSRF、临时上传和 Core 权限复核。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";

type Props = { owner: string; repo: string; branch: string; path?: string; initial?: string; expected: string; mode?: "edit" | "new" };
type Change = { path: string; content?: string; uploadId?: string; delete?: boolean; branch: string; expected: string; message: string };

async function csrf() { const response = await fetch("/api/auth/csrf", { cache: "no-store" }); const body = await response.json(); if (!response.ok || typeof body.data?.token !== "string") throw new Error("csrf"); return body.data.token as string; }
async function write(path: string, data: unknown, method: "POST" | "PATCH" = "POST") { const token = await csrf(); const response = await fetch(path, { method, headers: { "content-type": "application/json", "x-csrf-token": token }, body: JSON.stringify(data) }); const payload = await response.json().catch(() => null); if (!response.ok) { const error = new Error(payload?.error?.code ?? "write_failed"); (error as Error & { status?: number }).status = response.status; throw error; } return payload.data; }

export function CodeEditor({ owner, repo, branch, path: initialPath = "", initial = "", expected, mode = "edit" }: Props) {
  const t = useTranslations("repository"); const router = useRouter();
  const [path, setPath] = useState(initialPath); const [content, setContent] = useState(initial);
  const [message, setMessage] = useState(""); const [targetBranch, setTargetBranch] = useState(branch);
  const [renamed, setRenamed] = useState(initialPath); const [file, setFile] = useState<File | null>(null);
  const [newBranch, setNewBranch] = useState(false); const [deleteFile, setDeleteFile] = useState(false);
  const [preview, setPreview] = useState(false); const [pending, setPending] = useState(false); const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const base = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  async function chooseFile(event: ChangeEvent<HTMLInputElement>) { const selected = event.target.files?.[0]; if (!selected) return; setFile(selected); setPath(selected.name); if (mode === "new") setRenamed(selected.name); setContent(await selected.text()); setDeleteFile(false); }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (pending) return; setPending(true); setError("");
    try {
      let uploadId: string | undefined;
      if (newBranch) {
        if (!targetBranch.trim() || targetBranch.trim() === branch) throw new Error("invalid_branch");
        await write(`${base}/refs`, { name: targetBranch.trim(), target: expected });
      }
      if (!deleteFile && file && file.size > 512 * 1024) {
        const token = await csrf(); const data = new FormData(); data.set("file", file);
        const response = await fetch(`${base}/upload`, { method: "POST", headers: { "x-csrf-token": token }, body: data });
        const payload = await response.json().catch(() => null); if (!response.ok || typeof payload?.data?.uploadId !== "string") throw new Error(payload?.error?.code ?? "upload_failed"); uploadId = payload.data.uploadId;
      }
      const oldPath = mode === "edit" ? initialPath : ""; const changes: Change[] = [];
      if (deleteFile) {
        if (!oldPath) throw new Error("invalid_delete");
        changes.push({ path: oldPath, content: "", delete: true, branch: targetBranch.trim() || branch, expected, message: message.trim() || `Delete ${oldPath}` });
      } else {
        if (oldPath && renamed.trim() && renamed.trim() !== oldPath) changes.push({ path: oldPath, content: "", delete: true, branch: targetBranch.trim() || branch, expected, message: message.trim() || `Rename ${oldPath}` });
        changes.push({ path: (renamed.trim() || path.trim()), ...(uploadId ? { uploadId } : { content }), branch: targetBranch.trim() || branch, expected, message: message.trim() || `Update ${(renamed.trim() || path.trim())}` });
      }
      await write(`${base}/commit`, changes.length === 1 ? changes[0] : { files: changes });
      router.push(`/` + encodeURIComponent(owner) + `/` + encodeURIComponent(repo) + `/tree/` + (renamed.trim() || path.trim()).split("/").map(encodeURIComponent).join("/") + `?ref=${encodeURIComponent(targetBranch)}`); router.refresh();
    } catch (cause) { const status = (cause as Error & { status?: number }).status; setError(status === 409 || status === 412 ? t("edit_conflict") : t("edit_failed")); }
    finally { setPending(false); }
  }
  const before = initial.split(/\r?\n/); const after = content.split(/\r?\n/); const diff = after.map((line, index) => before[index] === line ? `  ${line}` : `+ ${line}`).join("\n");
  return <form className="panel mt-4 grid min-w-0 gap-4 p-4" onSubmit={submit} aria-label={t(mode === "new" ? "new_file" : "edit_file")}>
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <label className="grid gap-1.5 text-sm">{t("file_path")}<input value={renamed} required disabled={pending || deleteFile} onChange={event => setRenamed(event.target.value)} className="h-10 border border-border bg-background px-3" /></label>
      <label className="grid gap-1.5 text-sm">{t("commit_branch")}<input value={targetBranch} required disabled={pending || !newBranch} onChange={event => setTargetBranch(event.target.value)} className="h-10 border border-border bg-background px-3" /></label>
    </div>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={newBranch} disabled={pending} onChange={event => { setNewBranch(event.target.checked); if (!event.target.checked) setTargetBranch(branch); }} />{t("create_new_branch")}</label>
    <label className="grid gap-1.5 text-sm">{t("commit_message")}<input value={message} required disabled={pending} onChange={event => setMessage(event.target.value)} className="h-10 border border-border bg-background px-3" /></label>
    <label className="grid gap-1.5 text-sm">{t("file_content")}<textarea value={content} disabled={pending || deleteFile || Boolean(file && file.size > 512 * 1024)} onChange={event => { setFile(null); setContent(event.target.value); }} rows={16} className="min-h-64 w-full border border-border bg-background p-3 font-mono text-xs leading-6" /></label>
    <div className="flex flex-wrap items-center gap-2"><input ref={input} type="file" className="sr-only" onChange={chooseFile} /><Button type="button" variant="outline" disabled={pending || deleteFile} onClick={() => input.current?.click()}>{t("upload_file")}</Button><Button type="button" variant="ghost" disabled={pending || deleteFile} onClick={() => setPreview(value => !value)}>{preview ? t("hide_diff") : t("preview_diff")}</Button>{mode === "edit" && <Button type="button" variant="ghost" disabled={pending} onClick={() => { setDeleteFile(value => !value); setFile(null); }}>{deleteFile ? t("cancel_delete") : t("delete_file")}</Button>}<Button type="submit" disabled={pending || (!deleteFile && !path.trim()) || !message.trim()}>{pending ? t("saving") : t("commit_changes")}</Button></div>
    {preview && <pre className="max-h-80 overflow-auto border border-border bg-muted p-3 text-xs leading-6 whitespace-pre-wrap">{diff}</pre>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </form>;
}
