/**
 * [INPUT]: 当前组织、成员操作或默认仓库角色、弹窗关闭回调。
 * [OUTPUT]: 添加成员、编辑成员或修改默认仓库角色的独立弹窗，保存失败保留草稿且核对前禁止重放。
 * [POS]: 组织设置的成员管理操作，仅由所有者打开，实际写入由上游再次鉴权。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Avatar } from "@/components/pixels";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { roleNames } from "@/lib/directory";
import { ConfirmRemoval, SaveButton, useAccessMutation } from "./forms";
import { MemberPicker } from "./member-picker";

export type MemberAction =
  | { kind: "add" }
  | { kind: "edit"; login: string; role: string }
  | { kind: "default"; role: string };

export function MemberDialog({ org, action, onClose }: {
  org: string;
  action: MemberAction;
  onClose: () => void;
}) {
  const t = useTranslations("directory");
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [login, setLogin] = useState(action.kind === "edit" ? action.login : "");
  const [role, setRole] = useState(action.kind === "add" ? "member" : action.role);
  const { mutate, pending, feedback, blocked } = useAccessMutation();
  const policy = action.kind === "default";
  const options = policy
    ? Object.entries(roleNames).map(([value, name]) => ({ value, label: t("role_" + name) }))
    : ["member", "owner"].map(value => ({ value, label: t("role_" + value) }));
  if (action.kind === "edit") options.push({ value: "remove", label: t("remove_member") });

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('[role="combobox"]')?.focus();
  }, []);

  function close() {
    dialog.current?.close();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!policy && !login) return;
    const path = "/api/orgs/" + encodeURIComponent(org) + (policy ? "/policy" : "/members");
    void mutate(path, "PATCH", policy ? { role } : { login, role }, close);
  }

  return <dialog ref={dialog} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (pending) event.preventDefault(); }}
    onClick={event => { if (event.target === event.currentTarget && !pending) close(); }}
    className="panel org-member-dialog w-[min(28rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <form className="grid min-w-0 grid-cols-1" onSubmit={submit}>
      <header className="flex items-center justify-between gap-2 border-b border-border py-2 pl-4 pr-2 sm:py-3 sm:pl-5 sm:pr-3">
        <h2 className="text-base font-semibold" id={heading}>{t(policy ? "manage_default_role" : action.kind === "add" ? "add_member" : "edit_member")}</h2>
        <Button variant="ghost" size="icon" disabled={pending} aria-label={t("close")} onClick={close}><X aria-hidden /></Button>
      </header>
      <fieldset disabled={pending} className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm sm:gap-5 sm:p-5">
        {action.kind === "add" && <MemberPicker org={org} selected={login} onSelect={setLogin} />}
        {action.kind === "edit" && <div className="flex min-w-0 items-center gap-3">
          <Avatar name={login} /><span className="[overflow-wrap:anywhere]">@{login}</span>
        </div>}
        {policy && <p id={heading + "-help"} className="text-xs leading-5 text-muted-foreground">{t("default_role_help")}</p>}
        <Select label={t("role")} value={role} options={options} onChange={setRole} disabled={pending}
          inline describedBy={policy ? heading + "-help" : undefined} />
        <ConfirmRemoval required={role === "remove"} />
        {feedback}
      </fieldset>
      <footer className="flex flex-wrap justify-end gap-3 border-t border-border px-4 py-3 sm:px-5 sm:py-4">
        <Button variant="outline" disabled={pending} onClick={close}>{t("cancel")}</Button>
        <SaveButton pending={pending} disabled={blocked || (!policy && !login)} />
      </footer>
    </form>
  </dialog>;
}
