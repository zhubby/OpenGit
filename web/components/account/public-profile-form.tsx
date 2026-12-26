/**
 * [INPUT]: 本人公开资料、可见仓库和版本号。
 * [OUTPUT]: 公开资料弹窗编辑交互，写入成功后保留服务端版本。
 * [POS]: 账户资料页中的 P2-1 公开资料弹窗。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Pencil, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { PublicProfile } from "@/lib/account/public-profile";

type Repository = { id: string; owner: string; name: string; description?: string };

export function PublicProfileForm({ profile, repositories }: { profile: PublicProfile; repositories: Repository[] }) {
  const t = useTranslations("account");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const displayField = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(profile);
  const [savedProfile, setSavedProfile] = useState(profile);
  const [selected, setSelected] = useState(profile.pinned.map(repo => repo.id));
  const [savedSelected, setSavedSelected] = useState(profile.pinned.map(repo => repo.id));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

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
    setMessage(undefined);
    setFailed(false);
  }

  function beginEditing() {
    setValue(savedProfile);
    setSelected(savedSelected);
    setMessage(undefined);
    setFailed(false);
    setOpen(true);
  }

  function toggle(id: string) {
    setSelected(current => current.includes(id) ? current.filter(item => item !== id) : current.length >= 6 ? current : [...current, id]);
  }

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (pending) return;
    setPending(true); setFailed(false); setMessage(undefined);
    try {
      const profileChanged = ["display", "bio", "status", "statusExpires", "website"]
        .some(key => value[key as keyof PublicProfile] !== savedProfile[key as keyof PublicProfile]);
      const pinsChanged = selected.length !== savedSelected.length || selected.some((id, index) => id !== savedSelected[index]);
      let next = value;
      if (profileChanged) {
        next = await browserWrite<PublicProfile>("/api/account/profile", "PATCH", {
          display: value.display, bio: value.bio, status: value.status, statusExpires: value.statusExpires, website: value.website, version: value.version,
        });
        setValue(current => ({ ...current, ...next }));
        setSavedProfile(current => ({ ...current, ...next }));
      }
      if (pinsChanged) {
        const pinned = await browserWrite<{ repositories: string[]; version: string }>("/api/account/pinned-repositories", "PUT", { repositories: selected, version: next.version });
        const pinnedRows = selected.map(id => repositories.find(repo => repo.id === id)).filter((repo): repo is Repository => Boolean(repo)).map(repo => ({ id: repo.id, owner: repo.owner, name: repo.name, description: repo.description ?? "", branch: "", public: false, language: "Unknown", updated: "0" }));
        next = { ...next, pinned: pinnedRows, version: pinned.version };
        setValue(next);
        setSavedProfile(next);
        setSavedSelected(selected);
      }
      setMessage(t("profileSaved"));
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof WriteFailure && error.kind === "conflict" ? t("profileConflict") : t("profileSaveFailure"));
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
          <fieldset className="grid gap-2">
            <legend className="text-sm text-muted-foreground">{t("pinnedRepositories")}</legend>
            <p className="text-xs text-muted-foreground">{t("pinnedRepositoriesHelp")}</p>
            <div className="grid gap-2 sm:grid-cols-2">{repositories.map(repo => <label key={repo.id} className="flex min-w-0 items-start gap-3 border border-border bg-background p-3 text-sm transition-colors hover:border-primary hover:bg-muted"><input type="checkbox" checked={selected.includes(repo.id)} onChange={() => toggle(repo.id)} /><span className="min-w-0"><span className="block break-words font-semibold">{repo.owner}/{repo.name}</span><span className="block break-words text-xs text-muted-foreground">{repo.description}</span></span></label>)}</div>
          </fieldset>
        </fieldset>
        {message && <p role={failed ? "alert" : "status"} className={failed ? "text-sm text-destructive" : "text-sm text-primary"}>{message}</p>}
        <div className="flex flex-wrap justify-end gap-3 border-t border-border pt-4">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>{t("cancel")}</Button>
          <Button type="submit" disabled={pending}><Save aria-hidden />{t(pending ? "savingProfile" : "saveProfile")}</Button>
        </div>
      </form>
    </dialog>
  </>;
}
