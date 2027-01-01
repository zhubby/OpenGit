/**
 * [INPUT]: 管理目录中的组织资料或项目版本、当前所有者筛选和删除后的回退地址。
 * [OUTPUT]: 双语新增、编辑、关闭、重新打开与删除弹窗，确认时只提交一次。
 * [POS]: 组织和项目管理共用。保留打开时的原始资料，遇到过期或结果未知时提示重新读取。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import type { AdminOrganizationSummary, AdminProjectSummary } from "@/lib/admin/types";
import { asFailure, browserWrite } from "@/lib/api/browser-write";
import { pathPart } from "@/lib/resource-routes";

type Target = { kind: "organizations"; item?: AdminOrganizationSummary; detail?: boolean }
  | { kind: "projects"; item?: AdminProjectSummary; defaultOwner?: string; includeClosed?: boolean };
type Action = "create" | "edit" | "close" | "reopen" | "delete";
type Props = Target & { demo: boolean; previous?: string | null };
const actionStyle = "min-h-9 px-2 hover:bg-muted hover:text-primary disabled:opacity-50 md:min-h-8";
const input = "mt-1 block min-h-10 w-full min-w-0 border border-border bg-background px-3 text-sm";

export function DirectoryActions(props: Props) {
  const t = useTranslations("admin.directoryActions");
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [active, setActive] = useState<{ action: Action; target: Props }>();
  const disabled = props.demo || refreshing;

  function saved(name: string) {
    if (!active) return;
    const { action, target } = active;
    startTransition(() => {
      if (target.kind === "organizations" && target.detail && (action === "delete" || name !== target.item?.name)) {
        router.replace(action === "delete" ? "/admin/organizations" : "/admin/organizations/" + encodeURIComponent(name));
      } else if (target.previous && (action === "delete" || (action === "close" && target.kind === "projects" && !target.includeClosed))) {
        router.replace(target.previous, { scroll: false });
      } else router.refresh();
    });
  }

  function trigger(action: Action) {
    return <button type="button" disabled={disabled} onClick={() => setActive({ action, target: props })}
      className={actionStyle + (action === "delete" ? " text-destructive hover:underline" : "")}>{t(action)}</button>;
  }

  return <>
    {props.item ? <div className="col-span-full flex flex-wrap items-center justify-end gap-1 text-xs md:col-span-1">
      {trigger("edit")}
      {props.kind === "projects" && trigger(props.item.closed ? "reopen" : "close")}
      {trigger("delete")}
    </div> : <Button size="sm" disabled={disabled} onClick={() => setActive({ action: "create", target: props })}>
      <Plus aria-hidden />{t(props.kind + ".create")}
    </Button>}
    {active && <DirectoryDialog {...active} onClose={() => setActive(undefined)} onSaved={saved} />}
  </>;
}

function DirectoryDialog({ action, target, onClose, onSaved }: {
  action: Action; target: Target; onClose: () => void; onSaved: (name: string) => void;
}) {
  const t = useTranslations("admin.directoryActions");
  const common = useTranslations("admin.userManagement");
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const { kind, item } = target;
  const project = kind === "projects";
  const editing = action === "create" || action === "edit";
  const deleting = action === "delete";
  const [review, setReview] = useState(!editing);
  const [owner, setOwner] = useState(project ? item?.owner ?? target.defaultOwner ?? "" : "");
  const [name, setName] = useState(item?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [confirmName, setConfirmName] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [reload, setReload] = useState(false);
  const unchanged = item && pathPart(name.trim()) === item.name && description === item.description;
  const prefix = project ? owner + "/" : "";
  const fullName = prefix + name;
  const renamed = item && name !== item.name;
  const title = review ? t("confirm." + action) : t(kind + "." + action);
  const limit = project ? 8192 : 4096;

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>(review ? "[data-safe-focus]" : "input")?.focus();
  }, [review]);

  function check(event: FormEvent) {
    event.preventDefault();
    if (review || unchanged) return;
    const slug = pathPart(name.trim());
    const account = pathPart(owner.trim());
    if (!slug || (project && !account)) return setError(t("invalidName"));
    if (new TextEncoder().encode(description).length > limit || description.includes("\0")) {
      return setError(t("invalidDescription", { limit }));
    }
    setName(slug);
    if (account) setOwner(account);
    setError("");
    setReview(true);
  }

  async function confirm() {
    if (!review || pending || reload || (deleting && confirmName !== fullName)) return;
    const path = "/api/admin/" + kind;
    setPending(true);
    setError("");
    try {
      if (!item) {
        await browserWrite(path, "POST", project ? { owner, name, description } : { name, description });
      } else {
        const url = path + "/" + encodeURIComponent(project ? item.id : item.name);
        const original = project ? { version: item.version }
          : { expected: { name: item.name, description: item.description, avatarSeed: item.avatarSeed } };
        if (deleting) await browserWrite(url, "DELETE", { ...original, confirmName });
        else if (action === "edit") await browserWrite(url, "PATCH", {
          ...original, ...(renamed && { name }), ...(description !== item.description && { description }),
        });
        else await browserWrite(url, "PATCH", { ...original, closed: action === "close" });
      }
      dialog.current?.close();
      notify.success(t("success." + action, { name: fullName }));
      onSaved(name);
    } catch (cause) {
      const failure = asFailure(cause, true);
      const missing = failure.status === 404;
      setReload(failure.uncertain || (action !== "create" && (missing || failure.status === 409)));
      setError(failure.uncertain ? common("uncertain") : failure.status === 412 && deleting && !project ? t("blocked")
        : missing && action === "create" && project ? t("missingOwner") : missing ? t("missing")
        : failure.kind === "forbidden" ? t("forbidden") : failure.kind === "conflict" ? t("conflict")
        : failure.kind === "invalid" ? t("invalid") : common("failure"));
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (pending) event.preventDefault(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <h2 id={heading} className="border-b border-border px-4 py-3 text-base font-semibold">{title}</h2>
    <form onSubmit={check}>
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm">
        {!review ? <>
          {project && (item ? <p className="break-all text-muted-foreground">{t("ownerDisplay", { owner })}</p>
            : <label>{t("owner")}<input className={input} value={owner} onChange={e => setOwner(e.target.value)}
              autoComplete="off" autoCapitalize="none" required maxLength={80} /></label>)}
          <label>{t(kind + ".name")}<input className={input} value={name} onChange={e => setName(e.target.value)}
            autoComplete="off" autoCapitalize="none" required maxLength={80} /></label>
          <label>{t("description")}<textarea className={input + " resize-y py-2"} rows={3}
            value={description} onChange={e => setDescription(e.target.value)} maxLength={limit} /></label>
        </> : <>
          <div className="grid gap-1 break-all border-l-2 border-primary pl-3">
            {renamed && <span className="text-muted-foreground line-through">{prefix + item.name}</span>}
            <strong>{fullName}</strong>
            {editing && item?.description && description !== item.description &&
              <del className="whitespace-pre-wrap text-muted-foreground">{item.description}</del>}
            {editing && <span className="whitespace-pre-wrap">{description || t("noDescription")}</span>}
          </div>
          {action === "edit" ? renamed && <p>{t(kind + ".renameImpact")}</p>
            : <p className="leading-6">{t(kind + "." + action + "Impact")}</p>}
          {deleting && <label className="break-all">{t("typeName", { name: fullName })}
            <input data-safe-focus className={input} value={confirmName} onChange={e => setConfirmName(e.target.value)}
              disabled={pending || reload} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>}
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button size="sm" variant="outline" disabled={pending} data-safe-focus onClick={() => dialog.current?.close()}>{common("cancel")}</Button>
        {review && editing && !reload && <Button size="sm" disabled={pending} variant="ghost"
          onClick={() => { setReview(false); setError(""); }}>{common("back")}</Button>}
        {reload ? <Button size="sm" onClick={() => window.location.reload()}>{common("reload")}</Button>
          : review ? <Button key="confirm" size="sm" variant={deleting ? "destructive" : "default"}
            disabled={pending || (deleting && confirmName !== fullName)} onClick={() => void confirm()}>
            {pending ? common("saving") : title}
          </Button> : <Button key="review" type="submit" size="sm" disabled={unchanged}>{common("review")}</Button>}
      </footer>
    </form>
  </dialog>;
}
