/**
 * [INPUT]: 仓库管理操作、打开弹窗时的版本与所有者、管理员输入的表单和确认名称。
 * [OUTPUT]: 双语资料复核、归档确认和回收站操作，成功后刷新列表，冲突或结果不明时提示重新读取。
 * [POS]: 只向同源管理员接口提交一次操作，关闭即卸载草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { BookMarked, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import type { AdminRepository } from "@/lib/admin/repositories";
import { pathPart } from "@/lib/resource-routes";

export type RepositoryAction = { kind: "create"; repo?: never } |
  { kind: "edit" | "archive" | "unarchive" | "delete" | "restore"; repo: AdminRepository };

export function RepositoryDialog({ action, defaultOwner, onClose, onSaved }: {
  action: RepositoryAction; defaultOwner: string; onClose: () => void; onSaved: () => void;
}) {
  const t = useTranslations("admin.repositoryManagement");
  const directory = useTranslations("admin.directoryActions");
  const common = useTranslations("admin.userManagement");
  const account = useTranslations("account");
  const labels = useTranslations("repository");
  const dialog = useRef<HTMLDialogElement>(null);
  const { kind, repo } = action;
  const editing = kind === "create" || kind === "edit";
  const [review, setReview] = useState(!editing);
  const [owner, setOwner] = useState(repo?.owner ?? defaultOwner);
  const [name, setName] = useState(repo?.name ?? "");
  const [description, setDescription] = useState(repo?.description ?? "");
  const [isPublic, setPublic] = useState(repo?.public ?? false);
  const [readme, setReadme] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState(false);
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const reload = failure?.uncertain || (!!repo && (failure?.status === 404 || failure?.status === 409));
  const fullName = owner + "/" + name;
  const unchanged = kind === "edit" && pathPart(name.trim()) === repo.name && description === repo.description && isPublic === repo.public;
  const blocked = pending || waiting || unchanged || (kind === "delete" && confirmation !== fullName);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>(review ? "[data-safe-focus]" : "input")?.focus();
  }, [review]);

  function close() {
    if (pending) return;
    dialog.current?.close();
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked || reload) return;
    if (!review) {
      const slug = pathPart(name.trim());
      const login = pathPart(owner.trim());
      if (!slug || !login) return setError(directory("invalidName"));
      if (description.includes("\0") || new TextEncoder().encode(description).length > 4096) {
        return setError(directory("invalidDescription", { limit: 4096 }));
      }
      setName(slug);
      setOwner(login);
      setError("");
      setReview(true);
      return;
    }
    setPending(true);
    setFailure(undefined);
    const path = "/api/admin/repositories";
    try {
      if (!repo) {
        await browserWrite(path, "POST", { owner, name, description, public: isPublic, readme });
      } else {
        const url = path + "/" + repo.id;
        const version = repo.version;
        if (kind === "delete") await browserWrite(url, "DELETE", { version, confirmName: confirmation });
        else if (kind === "restore") await browserWrite(url, "PATCH", { version, restore: true, confirmName: fullName });
        else if (kind === "edit") await browserWrite(url, "PATCH", {
          version, ...(name !== repo.name && { name }), ...(description !== repo.description && { description }),
          ...(isPublic !== repo.public && { public: isPublic }),
        });
        else await browserWrite(url, "PATCH", { version, archived: kind === "archive" });
      }
      dialog.current?.close();
      notify.success(t("success." + kind, { name: fullName }));
      onSaved();
    } catch (cause) {
      setFailure(asFailure(cause, true));
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="repository-dialog-title" onCancel={event => { event.preventDefault(); close(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <header className="flex items-center justify-between gap-3 border-b border-border py-2 pl-4 pr-2">
      <h2 id="repository-dialog-title" className="flex items-center gap-2 font-semibold">
        <BookMarked size={18} className="shrink-0 text-primary" aria-hidden />{t("title." + kind)}
      </h2>
      <Button size="icon" variant="ghost" disabled={pending} onClick={close} aria-label={account("close")}><X aria-hidden /></Button>
    </header>
    <form onSubmit={submit} aria-busy={pending} noValidate>
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm sm:p-5">
        {!review ? <>
          {repo ? <p className="break-all text-muted-foreground">{directory("ownerDisplay", { owner })}</p> :
            <label className="grid min-w-0 gap-2">{directory("owner")}
              <input className="og-input" autoComplete="off" autoCapitalize="none" required maxLength={80}
                value={owner} onChange={event => setOwner(event.target.value)} />
            </label>}
          <label className="grid min-w-0 gap-2">{labels("repository_name")}
            <input className="og-input" autoComplete="off" autoCapitalize="none" required maxLength={80}
              value={name} onChange={event => setName(event.target.value)} />
          </label>
          <label className="grid min-w-0 gap-2">{directory("description")}
            <textarea className="og-input resize-y" rows={3} maxLength={4096} value={description} onChange={event => setDescription(event.target.value)} />
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-primary"
            checked={isPublic} onChange={event => setPublic(event.target.checked)} />{labels("public_repository")}</label>
          {!repo && <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-primary"
            checked={readme} onChange={event => setReadme(event.target.checked)} />{labels("initialize_readme")}</label>}
        </> : <>
          <div className="grid gap-2 break-all border-l-2 border-primary pl-3">
            {repo && repo.name !== name && <del className="text-muted-foreground">{owner + "/" + repo.name}</del>}
            <strong>{fullName}</strong>
            {editing && <span className="whitespace-pre-wrap">{description || directory("noDescription")}</span>}
            <span className="text-muted-foreground">{t(isPublic ? "public" : "private")}{!repo && readme && " · " + labels("initialize_readme")}</span>
          </div>
          {editing ? <>
            {isPublic && !repo?.public && <p className="text-[var(--amber)]">{t("publicWarning")}</p>}
            {repo && repo.name !== name && <p>{t("renameWarning")}</p>}
          </> : <p className="leading-6">{t("impact." + kind)}</p>}
          {kind === "delete" && <label className="grid min-w-0 gap-2 break-all">{directory("typeName", { name: fullName })}
            <input data-safe-focus disabled={pending || reload} className="og-input" autoComplete="off" autoCapitalize="none"
              spellCheck={false} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
          </label>}
        </>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {failure && <RequestFailure failure={failure} message={failure.status === 409 ? directory("conflict")
          : failure.status === 412 ? t("blocked") : undefined} />}
        {failure?.status === 404 && !repo && <p>{directory("missingOwner")}</p>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button data-safe-focus variant="outline" disabled={pending} onClick={close}>{common("cancel")}</Button>
        {review && editing && !reload && <Button variant="ghost" disabled={pending}
          onClick={() => { setReview(false); setFailure(undefined); }}>{common("back")}</Button>}
        {reload ? <Button onClick={() => window.location.reload()}>{common("reload")}</Button> :
          <Button key={review ? "confirm" : "review"} type="submit" variant={kind === "delete" ? "destructive" : "default"} disabled={blocked}>
            {pending ? common("saving") : review ? t("confirm." + kind) : common("review")}
          </Button>}
      </footer>
    </form>
  </dialog>;
}
