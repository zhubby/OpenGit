/**
 * [INPUT]: 文件、分支与编辑开始时的提交版本，用户选择的原始文件。
 * [OUTPUT]: 在线编辑与上传、按原分支头提交、冲突时仅对比完整 UTF-8 文本并保留草稿。
 * [POS]: 分支创建和文件提交分别确认，上传引用仅在同一页面和授权下复用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { asFailure, browserWrite, csrfToken, readFailure, WriteFailure } from "@/lib/api/browser-write";
import { repositoryHref } from "@/lib/resource-routes";
import { readResource } from "@/lib/api/recovery";

type Props = { owner: string; repo: string; branch: string; path?: string; initial?: string; expected: string; mode?: "edit" | "new"; onSaved?: () => void };
type Snapshot = { oid: string; content: string };
type Staged = { id: string; expires: number };

function previewDiff(before: string, after: string) {
  const left = before.split(/\r?\n/);
  const right = after.split(/\r?\n/);
  return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
    if (left[i] === right[i]) return "  " + left[i];
    return [left[i] !== undefined && "- " + left[i], right[i] !== undefined && "+ " + right[i]].filter(Boolean).join("\n");
  }).join("\n");
}

async function stageFile(base: string, file: File): Promise<Staged> {
  const data = new FormData();
  data.set("file", file);
  const expires = Date.now() + 30 * 60_000;
  const response = await fetch(base + "/upload", {
    method: "POST", redirect: "error", headers: { "x-csrf-token": await csrfToken() }, body: data,
  });
  if (!response.ok) throw await readFailure(response);
  const { uploadId } = (await response.json()).data;
  if (!/^[a-f0-9]{64}$/.test(uploadId)) throw new Error();
  return { id: uploadId, expires };
}

export function CodeEditor({ owner, repo, branch, path: initialPath = "", initial = "", expected, mode = "edit", onSaved }: Props) {
  const t = useTranslations("repository");
  const router = useRouter();
  // SSE 刷新属性时，已打开的编辑器仍针对原始提交保存。
  const [source, setSource] = useState<Snapshot>({ oid: expected, content: initial });
  const [current, setCurrent] = useState<Snapshot>();
  const [content, setContent] = useState(initial);
  const [message, setMessage] = useState("");
  const [target, setTarget] = useState(branch);
  const [renamed, setRenamed] = useState(initialPath);
  const [file, setFile] = useState<File>();
  const [staged, setStaged] = useState<Staged>();
  const [newBranch, setNewBranch] = useState(false);
  const [created, setCreated] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteFailure>();
  const [checkError, setCheckError] = useState<WriteFailure>();
  const { waiting } = useRetrySeconds(checkError?.retryAt ?? error?.retryAt);
  const [needsReview, setNeedsReview] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const base = `/api/repos/${owner}/${repo}`;
  const path = deleting ? initialPath : renamed.trim();
  const revision = target.trim();
  const tree = repositoryHref(owner, repo) + "/tree";
  const ref = "?ref=" + encodeURIComponent(revision);
  const href = tree + "/" + path.split("/").map(encodeURIComponent).join("/") + ref;
  const invalid = !path || !message.trim() || !revision || (newBranch && revision === branch);
  function resetFile() {
    setFile(undefined); setStaged(undefined);
    if (input.current) input.current.value = "";
  }
  function fail(failure: WriteFailure) {
    if (failure.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") {
      setContent(""); setMessage(""); resetFile(); setCurrent(undefined); setSource({ oid: "", content: "" });
    }
    setError(failure);
  }
  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    if (!selected.size || selected.size > 16 * 1024 * 1024) {
      fail(new WriteFailure("invalid", "UPLOAD_LIMIT"));
      return;
    }
    setError(undefined); setFile(selected); setStaged(undefined);
    setPreview(false);
    if (mode === "new") setRenamed(selected.name);
  }
  async function inspect() {
    if (busy.current) return;
    busy.current = true;
    setPending(true); setCheckError(undefined);
    try {
      const query = new URLSearchParams({ action: "file", revision, path: initialPath || path });
      const latest = await readResource<{ oid: string; dataBase64: string; truncated: boolean }>(base + "/code?" + query);
      if (!/^[0-9a-f]{40}$/.test(latest.oid) || latest.truncated) throw new Error();
      const bytes = Uint8Array.from(atob(latest.dataBase64), ch => ch.charCodeAt(0));
      if (bytes.includes(0)) throw new Error();
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      setCurrent({ oid: latest.oid, content: text });
      setPreview(!file);
    } catch (cause) {
      const failure = asFailure(cause);
      if (failure.status === 401 || failure.status === 403) fail(failure);
      else setCheckError(failure);
    } finally { busy.current = false; setPending(false); }
  }
  function accept(latest: Snapshot, keep: boolean) {
    if (!keep) {
      setContent(latest.content); setDeleting(false); resetFile(); setRenamed(initialPath);
    }
    setSource(latest); setNeedsReview(false); setCurrent(undefined); setError(undefined); setCheckError(undefined);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || pending || waiting || needsReview || branchError || invalid) return;
    busy.current = true;
    setPending(true); setError(undefined);
    let step: "upload" | "branch" | "commit" = "upload";
    try {
      let upload = staged;
      if (!deleting && file) {
        if (upload && Date.now() >= upload.expires) {
          resetFile();
          throw new WriteFailure("invalid", "UPLOAD_EXPIRED");
        }
        if (!upload) { upload = await stageFile(base, file); setStaged(upload); }
      }
      if (newBranch && !created) {
        step = "branch";
        await browserWrite(base + "/refs", "POST", { name: revision, target: source.oid });
        setCreated(true);
      }
      step = "commit";
      const common = { branch: revision, expected: source.oid, message: message.trim() };
      const changes = [];
      if (initialPath && (deleting || path !== initialPath)) changes.push({ ...common, path: initialPath, content: "", delete: true });
      if (!deleting) changes.push({ ...common, path, ...(upload ? { uploadId: upload.id } : { content }) });
      const data = await browserWrite<{ commit: { oid: string } }>(base + "/commit", "POST", changes.length === 1 ? changes[0] : { files: changes });
      if (!data?.commit?.oid) throw new Error();
      resetFile();
      router.push(deleting ? tree + ref : href);
      router.refresh();
      onSaved?.();
    } catch (cause) {
      const failure = asFailure(cause, step !== "upload");
      if (step === "commit" && (failure.uncertain || failure.kind === "conflict")) setNeedsReview(true);
      if (step === "commit" && staged && failure.status === 400) setStaged(undefined);
      fail(failure);
    } finally { setPending(false); busy.current = false; }
  }
  if (error?.kind === "forbidden" && error.code !== "CSRF_REQUIRED") return <RequestFailure failure={error} />;
  const locked = pending || needsReview || waiting;
  const branchError = newBranch && !created && (error?.kind === "conflict" || error?.uncertain);
  const field = "h-10 w-full min-w-0 border border-border bg-background px-3";
  return <form className="panel mt-4 grid min-w-0 grid-cols-1 gap-4 p-4" onSubmit={submit} aria-label={t(mode === "new" ? "new_file" : "edit_file")}>
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="grid min-w-0 grid-cols-1 gap-1.5 text-sm">{t("file_path")}<input value={renamed} required disabled={locked || deleting} onChange={event => setRenamed(event.target.value)} className={field} /></label>
      <label className="grid min-w-0 grid-cols-1 gap-1.5 text-sm">{t("commit_branch")}<input value={target} required disabled={locked || !newBranch || created} onChange={event => { setTarget(event.target.value); setError(undefined); }} className={field} /></label>
    </div>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={newBranch} disabled={locked || created} onChange={event => { setNewBranch(event.target.checked); setTarget(branch); setError(undefined); }} />{t("create_new_branch")}</label>
    {created && <p role="status" className="text-xs break-all">{t("branch_created", { branch: revision })}</p>}
    <label className="grid min-w-0 grid-cols-1 gap-1.5 text-sm">{t("commit_message")}<input value={message} required disabled={locked} onChange={event => setMessage(event.target.value)} className={field} /></label>
    <label className="grid min-w-0 grid-cols-1 gap-1.5 text-sm">{t("file_content")}<textarea value={content} disabled={locked || deleting || !!file} onChange={event => setContent(event.target.value)} rows={16} className="min-h-64 w-full border border-border bg-background p-3 font-mono text-xs leading-6" /></label>
    {file && <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      <span className="break-all">{file.name} · {file.size} B</span>
      {staged && <span role="status">{t("upload_staged")}</span>}
      <Button size="sm" variant="outline" disabled={locked} onClick={resetFile}>{t("remove_upload")}</Button>
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      <input ref={input} type="file" hidden aria-label={t("upload_file")} onChange={chooseFile} />
      <Button variant="outline" disabled={locked || deleting} onClick={() => input.current?.click()}>{t("upload_file")}</Button>
      <Button variant="ghost" disabled={pending || !!file} onClick={() => setPreview(value => !value)}>{preview ? t("hide_diff") : t("preview_diff")}</Button>
      {mode === "edit" && <Button variant="ghost" disabled={locked} onClick={() => { setDeleting(value => !value); resetFile(); }}>{deleting ? t("cancel_delete") : t("delete_file")}</Button>}
      <Button type="submit" disabled={locked || invalid || !!branchError}>{pending ? t("saving") : t("commit_file")}</Button>
    </div>
    {error && <RequestFailure failure={error} message={error.code === "UPLOAD_LIMIT" ? t("upload_limit") : error.code === "UPLOAD_EXPIRED" ? t("upload_expired") :
      branchError ? t(error.uncertain ? "branch_unconfirmed" : "branch_exists") : error.kind === "conflict" ? t("edit_conflict") : undefined} />}
    {checkError && <RequestFailure failure={checkError} />}
    {(needsReview || branchError) && <div className="flex flex-wrap items-center gap-3 text-xs">
      {needsReview && <Button variant="outline" disabled={pending || waiting} onClick={inspect}>{t("check_branch")}</Button>}
      <Link href={tree + ref} target="_blank" rel="noreferrer" className="terminal-link">{t("view_branch")}</Link>
    </div>}
    {current && <div className="grid min-w-0 gap-3 text-xs break-all" aria-live="polite">
      <strong>{t("branch_version", { oid: current.oid })}</strong>
      <p>{t("review_branch")}</p>
      {file && <pre className="max-h-60 overflow-auto">{current.content}</pre>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={pending} onClick={() => accept(current, false)}>{t("load_server")}</Button>
        <Button variant="outline" disabled={pending} onClick={() => accept(current, true)}>{t("keep_draft")}</Button>
      </div>
    </div>}
    {preview && !file && <pre className="max-h-80 overflow-auto border border-border bg-muted p-3 text-xs leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{previewDiff((current ?? source).content, deleting ? "" : content)}</pre>}
  </form>;
}
