/**
 * [INPUT]: Release 草稿或创建字段、仓库路径和真实 BFF 写入接口。
 * [OUTPUT]: 浏览器创建、编辑、发布和附件上传交互，失败保留表单。
 * [POS]: Release 真实写入界面，权限最终由 OpenGit 执行。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { LiveRelease } from "@/lib/releases-live/contracts";
import { Button } from "@/components/ui/button";

function key(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function upload(path: string, file: File) {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  const proof = await csrf.json();
  if (!csrf.ok || typeof proof.data?.token !== "string") throw new WriteFailure("unavailable");
  const response = await fetch(path, { method: "POST", headers: { "x-csrf-token": proof.data.token, "x-asset-name-b64url": key(file.name), "x-asset-size": String(file.size) }, body: file });
  if (!response.ok) throw new WriteFailure(response.status === 403 ? "forbidden" : response.status === 400 || response.status === 413 ? "invalid" : "unavailable");
}

export function ReleaseEditor({ repo, item }: { repo: string; item?: LiveRelease }) {
  const t = useTranslations("releases"); const router = useRouter(); const busy = useRef(false);
  const [tag, setTag] = useState(item?.tag ?? ""); const [name, setName] = useState(item?.title ?? ""); const [target, setTarget] = useState(item?.target ?? "main"); const [body, setBody] = useState(item?.body ?? ""); const [draft, setDraft] = useState(item?.draft ?? true); const [prerelease, setPrerelease] = useState(item?.prerelease ?? false); const [file, setFile] = useState<File>(); const [error, setError] = useState(""); const [saved, setSaved] = useState(false); const [pending, setPending] = useState(false);
  const route = `/api/repos/${repo}/releases${item ? `/${key(item.tag)}` : ""}`;
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy.current) return; busy.current = true; setPending(true); setError(""); setSaved(false);
    try {
      const result = item ? await browserWrite<{ release: LiveRelease }>(route, "PATCH", { version: item.version, target, name, body, draft, prerelease }) : await browserWrite<{ release: LiveRelease }>(route, "POST", { tag, target, name: name || tag, body, draft, prerelease }, crypto.randomUUID());
      if (file) await upload(`/api/repos/${repo}/releases/${key(result.release.tag)}/assets`, file);
      setSaved(true); router.push(`/repos/${repo}/releases/${key(result.release.tag)}`); router.refresh();
    } catch (cause) { setError(t(`write_${cause instanceof WriteFailure ? cause.kind : "unavailable"}`)); }
    finally { busy.current = false; setPending(false); }
  }
  return <form onSubmit={submit} className="panel mb-5 grid gap-4 p-5" aria-label={t(item ? "edit_release" : "create_release")}>
    <div className="grid gap-4 sm:grid-cols-2"><label>{t("tag")}<input required disabled={Boolean(item)} maxLength={240} value={tag} onChange={event => setTag(event.target.value)} className="mt-2 w-full border border-border bg-background p-3 text-sm" /></label><label>{t("target")}<input maxLength={240} value={target} onChange={event => setTarget(event.target.value)} className="mt-2 w-full border border-border bg-background p-3 text-sm" /></label></div>
    <label>{t("title")}<input required maxLength={240} value={name} onChange={event => setName(event.target.value)} className="mt-2 w-full border border-border bg-background p-3 text-sm" /></label>
    <label>{t("release_notes")}<textarea rows={5} maxLength={65536} value={body} onChange={event => setBody(event.target.value)} className="mt-2 w-full border border-border bg-background p-3 text-sm" /></label>
    <label>{t("asset_upload")}<input type="file" onChange={event => setFile(event.target.files?.[0])} className="mt-2 block w-full text-sm" /><span className="mt-1 block text-xs text-muted-foreground">{t("asset_upload_hint")}</span></label>
    <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={draft} onChange={event => setDraft(event.target.checked)} />{t("draft")}</label><label className="flex items-center gap-2"><input type="checkbox" checked={prerelease} onChange={event => setPrerelease(event.target.checked)} />{t("preview")}</label></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{saved && <p role="status" className="text-sm text-primary">{t("saved")}</p>}
    <Button type="submit" disabled={pending}>{pending ? t("saving") : t(item ? "save_release" : "create_release")}</Button>
  </form>;
}
