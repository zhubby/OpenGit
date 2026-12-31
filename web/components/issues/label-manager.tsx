/**
 * [INPUT]: 仓库路径、可管理的议题标签和可选的外层候选项更新回调。
 * [OUTPUT]: 创建、编辑颜色与描述、确认删除的双语标签弹窗，切换操作时在布局阶段交接焦点。
 * [POS]: 议题列表与表单共用，弹窗表单独立挂载，保留外层未提交的议题草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Check, Pencil, Plus, Tags, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { labelColor, type IssueLabel } from "@/lib/issues/labels";

type Props = {
  owner: string;
  repo: string;
  labels: IssueLabel[];
  onChange?: (labels: IssueLabel[]) => void;
  compact?: boolean;
};
type Action = "create" | "edit" | "delete";
const colors = ["38bd86", "4d9cf4", "a286f5", "de78ae", "ed6262", "ef9944", "e6c34e", "859b92"];
const blank: IssueLabel = { name: "", color: colors[0], description: "" };
const input = "block h-10 w-full min-w-0 border border-border bg-background px-3 text-sm focus:border-primary focus:outline-none read-only:text-muted-foreground";

export function LabelManager({ compact, ...props }: Props) {
  const t = useTranslations("issues");
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" aria-haspopup="dialog" variant={compact ? "ghost" : "outline"} size="sm"
      className={compact ? "h-7 gap-1.5 px-1.5" : undefined}
      onClick={event => { event.currentTarget.focus(); setOpen(true); }}>
      <Tags aria-hidden />{t("label_manager_title")}
    </Button>
    {open && createPortal(<LabelDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}

function LabelDialog({ owner, repo, labels, onChange, close }: Props & { close: () => void }) {
  const t = useTranslations("issues");
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const descriptionInput = useRef<HTMLInputElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const heading = useId();
  const [items, setItems] = useState(labels);
  const [action, setAction] = useState<Action>("create");
  const [draft, setDraft] = useState(blank);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const color = labelColor(draft.color);
  const creating = action === "create";
  const removing = action === "delete";
  const name = creating ? draft.name.trim() : draft.name;
  const path = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/labels`;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  // 在浏览器接受下一次输入前移动焦点，避免延迟回调中断用户对颜色字段的编辑。
  useLayoutEffect(() => {
    if (pending) return;
    const field = creating ? nameInput : removing ? cancelDelete : descriptionInput;
    field.current?.focus();
  }, [creating, removing, pending]);

  function updateDraft(patch: Partial<IssueLabel>) {
    setDraft(current => ({ ...current, ...patch }));
  }

  function select(next: Action, label = blank) {
    setAction(next);
    setDraft(label);
    setError("");
    setNotice("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    // Portal 的提交仍会沿 React 组件树冒泡，需要显式隔离外层议题表单。
    event.preventDefault();
    event.stopPropagation();
    if (busy.current) return;
    setNotice("");
    setError("");
    if (!name || (!removing && !color)) { setError(t("label_manager_invalid")); return; }
    busy.current = true;
    setPending(true);
    try {
      const data = await browserWrite<{ labels: IssueLabel[] }>(
        path, creating ? "POST" : removing ? "DELETE" : "PATCH",
        removing ? { name } : { name, color, description: draft.description.trim() },
      );
      setItems(data.labels);
      if (onChange) onChange(data.labels);
      else router.refresh();
      select("create");
      setNotice(t(removing ? "label_manager_deleted" : "label_manager_saved", { name }));
    } catch (cause) {
      const kind = cause instanceof WriteFailure ? cause.kind : "unavailable";
      if (kind === "conflict") setError(t(removing ? "label_manager_used" : "label_manager_duplicate"));
      else if (kind === "forbidden") setError(t("label_manager_forbidden"));
      else setError(t(kind === "invalid" ? "label_manager_invalid" : "label_manager_failed"));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={heading}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-xl max-w-[calc(100%-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/60"
    onCancel={event => { if (pending) event.preventDefault(); }}
    onClose={event => { if (!event.currentTarget.open) close(); }}
    onClick={event => { if (!pending && event.target === event.currentTarget) event.currentTarget.close(); }}>
    <header className="panel-heading sticky top-0 z-10">
      <h2 id={heading} className="flex items-center gap-2 font-semibold"><Tags size={17} aria-hidden />{t("label_manager_title")}</h2>
      <Button size="icon" variant="ghost" aria-label={t("label_manager_close")} disabled={pending} onClick={() => dialog.current?.close()}><X aria-hidden /></Button>
    </header>
    <form onSubmit={submit} className="grid grid-cols-1 gap-3 border-b border-border p-4 text-sm sm:p-5" aria-label={t("label_manager_title")}>
      {removing ? <p className="break-all leading-relaxed">{t("label_manager_confirm", { name })}</p> :
        <fieldset disabled={pending} className="grid min-w-0 grid-cols-1 gap-3">
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <label className="grid gap-1.5">{t("label_manager_name")}
              <input ref={nameInput} className={input} required maxLength={128} readOnly={!creating} autoComplete="off"
                value={draft.name} onChange={event => updateDraft({ name: event.target.value })} />
            </label>
            <div className="grid gap-1.5">
              <label htmlFor={heading + "-color"}>{t("label_manager_color")}</label>
              <div className="flex min-w-0 items-center gap-2">
                <input type="color" value={"#" + (color ?? blank.color)} aria-label={t("label_manager_picker")}
                  onChange={event => updateDraft({ color: event.target.value.slice(1) })}
                  className="size-10 shrink-0 cursor-pointer border border-border bg-background px-1" />
                <input id={heading + "-color"} className={input + " font-mono"} required spellCheck={false} autoComplete="off"
                  maxLength={7} value={draft.color} onChange={event => updateDraft({ color: event.target.value })} />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("label_manager_palette")}>
            {colors.map(value => <button type="button" key={value} aria-label={"#" + value} aria-pressed={value === color}
              className="grid size-7 place-items-center rounded-full border border-transparent hover:border-foreground aria-pressed:border-foreground"
              onClick={() => updateDraft({ color: value })}>
              <span className="grid size-5 place-items-center rounded-full text-black" style={{ backgroundColor: "#" + value }}>
                {value === color && <Check size={14} aria-hidden />}
              </span>
            </button>)}
          </div>
          <label className="grid gap-1.5">{t("label_manager_description")}
            <input ref={descriptionInput} className={input} maxLength={512} value={draft.description}
              onChange={event => updateDraft({ description: event.target.value })} />
          </label>
        </fieldset>}
      {error && <p role="alert" className="text-xs leading-5 text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {notice && <p role="status" className="mr-auto min-w-0 flex-1 basis-36 break-all text-xs text-primary">{notice}</p>}
        {!creating && <Button ref={cancelDelete} size="sm" variant="outline" disabled={pending} onClick={() => select("create")}>{t("label_manager_cancel")}</Button>}
        <Button type="submit" size="sm" variant={removing ? "destructive" : "default"} disabled={pending || !name}>
          {creating && <Plus aria-hidden />}{t(pending ? "saving" : creating ? "label_manager_create" : removing ? "label_manager_delete_confirm" : "save_changes")}
        </Button>
      </div>
    </form>
    <section className="px-4 pb-2 sm:px-5">
      <h3 className="section-label py-3 text-muted-foreground">{t("labels")} <span className="tabular-nums">{items.length}</span></h3>
      {!items.length && <p className="pb-3 text-sm text-muted-foreground">{t("label_manager_empty")}</p>}
      <ul className="divide-y divide-border">
        {items.map(item => <li key={item.name} className="flex items-center gap-2 py-2">
          <span className="size-3 shrink-0 rounded-full border border-white/20" style={{ backgroundColor: "#" + item.color }} aria-hidden />
          <div className="min-w-0 flex-1 break-all text-sm">
            <bdi className="font-semibold">{item.name}</bdi>
            {item.description && <p className="mt-1 text-xs leading-5 text-muted-foreground">{item.description}</p>}
          </div>
          <Button variant="ghost" size="icon" disabled={pending} onClick={() => select("edit", item)}
            aria-label={t("label_manager_edit", { name: item.name })} title={t("label_manager_edit", { name: item.name })}><Pencil aria-hidden /></Button>
          <Button variant="ghost" size="icon" className="hover:text-destructive" disabled={pending} onClick={() => select("delete", item)}
            aria-label={t("label_manager_delete", { name: item.name })} title={t("label_manager_delete", { name: item.name })}><Trash2 aria-hidden /></Button>
        </li>)}
      </ul>
    </section>
  </dialog>;
}
