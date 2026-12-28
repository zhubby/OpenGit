/**
 * [INPUT]: Release 草稿或创建字段、仓库路径和真实 BFF 写入接口。
 * [OUTPUT]: 弹窗创建后跳转至可读标签地址，详情页支持原地编辑、发布与上传，失败保留输入。
 * [POS]: Release 真实写入界面，权限最终由 OpenGit 执行。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { releaseHref } from "@/lib/resource-routes";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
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
  const t = useTranslations("releases");
  const [open, setOpen] = useState(false);
  if (item) return <ReleaseForm repo={repo} item={item} />;
  return <>
    <Button aria-haspopup="dialog" onClick={event => { event.currentTarget.focus(); setOpen(true); }}>
      <Plus aria-hidden />{t("create_release")}
    </Button>
    {open && <ReleaseForm repo={repo} onClose={() => setOpen(false)} />}
  </>;
}

function ReleaseForm({ repo, item, onClose }: { repo: string; item?: LiveRelease; onClose?: () => void }) {
  const t = useTranslations("releases");
  const router = useRouter();
  const busy = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const tagField = useRef<HTMLInputElement>(null);
  const [tag, setTag] = useState(item?.tag ?? "");
  const [name, setName] = useState(item?.title ?? "");
  const [target, setTarget] = useState(item?.target ?? "main");
  const [body, setBody] = useState(item?.body ?? "");
  const [draft, setDraft] = useState(item?.draft ?? true);
  const [prerelease, setPrerelease] = useState(item?.prerelease ?? false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);
  const route = `/api/repos/${repo}/releases${item ? `/${item.key}` : ""}`;

  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    modal.showModal();
    tagField.current?.focus();
    return () => modal.close();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    setSaved(false);
    try {
      const result = item
        ? await browserWrite<{ release: LiveRelease }>(route, "PATCH", { version: item.version, target, name, body, draft, prerelease })
        : await browserWrite<{ release: LiveRelease }>(route, "POST", { tag, target, name: name || tag, body, draft, prerelease }, crypto.randomUUID());
      if (file) await upload(`/api/repos/${repo}/releases/${result.release.key}/assets`, file);
      if (item) {
        setSaved(true);
        router.refresh();
      } else {
        dialog.current?.close();
        router.push(releaseHref(repo, result.release.tag));
      }
    } catch (cause) {
      setError(t(`write_${cause instanceof WriteFailure ? cause.kind : "unavailable"}`));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const field = "mt-2 block w-full min-w-0 border border-border bg-background p-3 text-sm";
  const form = <form onSubmit={submit} className={item ? "panel mb-5 grid gap-4 p-5" : "grid gap-4 p-4 text-sm sm:p-5"} aria-label={t(item ? "edit_release" : "create_release")}>
    <fieldset className="grid min-w-0 grid-cols-1 gap-4" disabled={pending}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label>{t("tag")}<input ref={tagField} required disabled={Boolean(item)} maxLength={240} value={tag} onChange={event => setTag(event.target.value)} className={field} /></label>
        <label>{t("target")}<input maxLength={240} value={target} onChange={event => setTarget(event.target.value)} className={field} /></label>
      </div>
      <label>{t("title")}<input required maxLength={240} value={name} onChange={event => setName(event.target.value)} className={field} /></label>
      <label>{t("release_notes")}<textarea rows={5} maxLength={65536} value={body} onChange={event => setBody(event.target.value)} className={field} /></label>
      <label>{t("asset_upload")}<input type="file" onChange={event => setFile(event.target.files?.[0])} className="mt-2 block w-full min-w-0 text-sm" /><span className="mt-1 block text-xs text-muted-foreground">{t("asset_upload_hint")}</span></label>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft} onChange={event => setDraft(event.target.checked)} />{t("draft")}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={prerelease} onChange={event => setPrerelease(event.target.checked)} />{t("preview")}</label>
      </div>
    </fieldset>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {saved && <p role="status" className="text-sm text-primary">{t("saved")}</p>}
    <div className={item ? "grid" : "flex flex-wrap justify-end gap-3"}>
      {!item && <Button variant="outline" disabled={pending} onClick={() => dialog.current?.close()}>{t("cancel")}</Button>}
      <Button type="submit" disabled={pending}>{pending ? t("saving") : t(item ? "save_release" : "create_release")}</Button>
    </div>
  </form>;

  if (item) return form;
  return <dialog ref={dialog} aria-labelledby="create-release-title"
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-2xl max-w-[calc(100%-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/60"
    onCancel={event => { if (pending) event.preventDefault(); }}
    onClose={event => { if (!event.currentTarget.open) onClose?.(); }}
    onClick={event => { if (!pending && event.target === event.currentTarget) event.currentTarget.close(); }}>
    <header className="panel-heading">
      <h2 id="create-release-title" className="font-semibold">{t("create_release")}</h2>
      <Button size="icon" variant="ghost" aria-label={t("close")} disabled={pending} onClick={() => dialog.current?.close()}><X aria-hidden /></Button>
    </header>
    {form}
  </dialog>;
}
