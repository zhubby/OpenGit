/**
 * [INPUT]: 本人公开资料与版本号。
 * [OUTPUT]: 仅提交已修改的公开资料字段并保留服务端版本，顶部通知保存成功，弹窗保留错误提示。
 * [POS]: 账户资料页中的 P2-1 公开资料弹窗。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Pencil, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { PublicProfile } from "@/lib/account/public-profile";

export function PublicProfileForm({ profile }: { profile: PublicProfile }) {
  const t = useTranslations("account");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const displayField = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(profile);
  const [savedProfile, setSavedProfile] = useState(profile);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [open, setOpen] = useState(false);

  // 新账号可能尚未设置显示名，修改简介时不能把空显示名作为变更提交。
  const changes: Record<string, string> = {};
  for (const key of ["display", "bio", "status", "website"] as const) {
    if (value[key] !== savedProfile[key]) changes[key] = value[key];
  }
  const canSave = !pending && Object.keys(changes).length > 0;

  useEffect(() => {
    const modal = dialog.current;
    if (!modal || !open) return;
    modal.showModal();
    displayField.current?.focus();
    return () => {
      if (modal.open) modal.close();
    };
  }, [open]);

  function close() {
    if (pending) return;
    dialog.current?.close();
    setOpen(false);
    setFailure(undefined);
  }

  function beginEditing() {
    setValue(savedProfile);
    setFailure(undefined);
    setOpen(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setPending(true);
    setFailure(undefined);
    try {
      const next = await browserWrite<PublicProfile>("/api/account/profile", "PATCH", {
        ...changes, version: value.version,
      });
      setValue(next);
      setSavedProfile(next);
      notify.success(t("profileSaved"));
    } catch (error) {
      setFailure(error instanceof WriteFailure && error.kind === "conflict" ? t("profileConflict") : t("profileSaveFailure"));
    } finally { setPending(false); }
  }

  return <>
    <Button ref={trigger} variant="outline" aria-haspopup="dialog" onClick={beginEditing}>
      <Pencil aria-hidden />{t("editPublicProfile")}
    </Button>
    <dialog ref={dialog} aria-labelledby="public-profile-dialog-title"
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-3xl max-w-[calc(100%-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70"
      onCancel={event => { if (pending) event.preventDefault(); }}
      onClose={() => { setOpen(false); trigger.current?.focus(); }}
      onClick={event => { if (!pending && event.target === event.currentTarget) close(); }}>
      <header className="panel-heading">
        <div>
          <h2 id="public-profile-dialog-title" className="font-semibold">{t("editPublicProfile")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("publicProfileHelp")}</p>
        </div>
        <Button size="icon" variant="ghost" aria-label={t("close")} disabled={pending} onClick={close}><X aria-hidden /></Button>
      </header>
      <form onSubmit={save} className="grid gap-5 p-4 sm:p-6">
        <fieldset className="grid gap-5" disabled={pending}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-2 text-sm"><span className="text-muted-foreground">{t("displayName")}</span><input ref={displayField} className="og-input" value={value.display} maxLength={120} onChange={event => setValue({ ...value, display: event.target.value })} /></label>
            <label className="grid gap-2 text-sm"><span className="text-muted-foreground">{t("website")}</span><input className="og-input" type="url" placeholder="https://" value={value.website} maxLength={240} onChange={event => setValue({ ...value, website: event.target.value })} /></label>
          </div>
          <label className="grid gap-2 text-sm"><span className="text-muted-foreground">{t("bio")}</span><textarea className="og-input min-h-28 resize-y" maxLength={512} value={value.bio} onChange={event => setValue({ ...value, bio: event.target.value })} /></label>
          <label className="grid gap-2 text-sm"><span className="text-muted-foreground">{t("statusText")}</span><input className="og-input" maxLength={160} value={value.status} onChange={event => setValue({ ...value, status: event.target.value })} /></label>
        </fieldset>
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <div className="flex flex-wrap justify-end gap-3 border-t border-border pt-4">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>{t("cancel")}</Button>
          <Button type="submit" disabled={!canSave}><Save aria-hidden />{t(pending ? "savingProfile" : "saveProfile")}</Button>
        </div>
      </form>
    </dialog>
  </>;
}
