/**
 * [INPUT]: 管理操作、目标用户或新账号信息。
 * [OUTPUT]: 新增和角色分配先核对草稿，启停及删除显示影响，确认后只提交一次。
 * [POS]: 用户管理弹窗。密码只在新增请求发送，结果未知时需先刷新列表。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { Select } from "@/components/ui/select";
import { accountEmail } from "@/lib/account/email";
import type { AdminUser } from "@/lib/admin/users";
import { asFailure, browserWrite } from "@/lib/api/browser-write";
import { pathPart } from "@/lib/resource-routes";

export type UserAction = { kind: "create" } | { kind: "role" | "enable" | "disable" | "delete"; user: AdminUser };
const input = "mt-1 block min-h-10 w-full min-w-0 border border-border bg-background px-3 text-sm";

export function UserDialog({ action, onClose, onSaved }: { action: UserAction; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("admin.userManagement");
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const { kind } = action;
  const hasForm = kind === "create" || kind === "role";
  const [review, setReview] = useState(!hasForm);
  const [login, setLogin] = useState(action.kind === "create" ? "" : action.user.login);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState(action.kind === "role" && action.user.admin ? "admin" : "user");
  const [confirmLogin, setConfirmLogin] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const admin = role === "admin";
  const unchanged = action.kind === "role" && admin === action.user.admin;
  const operation = kind === "role" ? (admin ? "promote" : "demote") : kind;
  const title = review ? t("confirm." + operation) : t(kind === "create" ? "create" : "assign");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const element = dialog.current;
    element?.querySelector<HTMLElement>(review ? '[data-safe-focus]' : 'input:not([type="hidden"]), [role="combobox"]')?.focus();
  }, [review]);

  function check(event: FormEvent) {
    event.preventDefault();
    if (unchanged) return;
    if (kind === "create") {
      const name = pathPart(login.trim());
      const address = accountEmail(email);
      const bytes = new TextEncoder().encode(password).length;
      if (!name || !address || bytes < 8 || bytes > 256) {
        setError(t(!name ? "invalidLogin" : !address ? "invalidEmail" : "passwordHelp"));
        return;
      }
      setLogin(name);
      setEmail(address);
    }
    setError("");
    setReview(true);
  }

  async function confirm() {
    if (!review || pending || uncertain || unchanged || (kind === "delete" && confirmLogin !== login)) return;
    setPending(true);
    setError("");
    try {
      const path = "/api/admin/users";
      if (kind === "create") await browserWrite(path, "POST", { login, email, password, admin });
      else if (kind === "delete") await browserWrite(path, "DELETE", { login, confirmLogin });
      else await browserWrite(path, "PATCH", kind === "role" ? { login, admin } : { login, disabled: kind === "disable" });
      dialog.current?.close();
      notify.success(t("success." + operation, { login }));
      onSaved();
    } catch (cause) {
      const failure = asFailure(cause, true);
      setUncertain(failure.uncertain);
      setError(t(failure.uncertain ? "uncertain" : failure.kind === "forbidden" ? "forbidden"
        : kind === "create" && failure.kind === "conflict" ? "duplicate"
        : failure.kind === "conflict" ? "blocked" : failure.kind === "invalid" ? "invalid" : "failure"));
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (pending) event.preventDefault(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <h2 id={heading} className="border-b border-border px-4 py-3 text-base font-semibold">{title}</h2>
    <form onSubmit={check}>
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm">
        {!review && kind === "create" ? <>
          <label>{t("login")}<input className={input} value={login} onChange={e => setLogin(e.target.value)} required maxLength={80} autoComplete="off" autoCapitalize="none" /></label>
          <label>{t("email")}<input className={input} type="email" required value={email} onChange={e => setEmail(e.target.value)} maxLength={254} autoComplete="off" /></label>
          <label>{t("password")}<input className={input} type="password" required value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" aria-describedby={heading + "-password"} /></label>
          <p id={heading + "-password"} className="-mt-2 text-xs text-muted-foreground">{t("passwordHelp")}</p>
        </> : <div className="grid gap-1 break-all border-l-2 border-primary pl-3">
          <strong>{login}</strong>
          {kind === "create" && <span className="text-muted-foreground">{email}</span>}
          {review && hasForm && <span>{action.kind === "role" && t(action.user.admin ? "admin" : "user") + " → "}{t(role)}</span>}
        </div>}
        {!review && <Select label={t("role")} inline value={role} onChange={setRole}
          options={["user", "admin"].map(value => ({ value, label: t(value) }))} />}
        {review && <p className="leading-6">{t("impact." + (kind === "create" && admin ? "createAdmin" : operation))}</p>}
        {kind === "delete" && <label className="break-all">{t("typeLogin", { login })}
          <input data-safe-focus className={input} value={confirmLogin} onChange={e => setConfirmLogin(e.target.value)}
            disabled={pending || uncertain} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        </label>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button size="sm" variant="outline" disabled={pending} data-safe-focus onClick={() => dialog.current?.close()}>{t("cancel")}</Button>
        {review && hasForm && !uncertain && <Button size="sm" disabled={pending} variant="ghost"
          onClick={() => { setReview(false); setError(""); }}>{t("back")}</Button>}
        {uncertain ? <Button size="sm" onClick={() => window.location.reload()}>{t("reload")}</Button>
          : review ? <Button key="confirm" size="sm" variant={kind === "delete" || kind === "disable" ? "destructive" : "default"}
            disabled={pending || (kind === "delete" && confirmLogin !== login)} onClick={() => void confirm()}>
            {pending ? t("saving") : title}
          </Button> : <Button key="review" type="submit" size="sm" disabled={unchanged}>{t("review")}</Button>}
      </footer>
    </form>
  </dialog>;
}
