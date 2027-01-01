/**
 * [INPUT]: 当前密码、新密码与确认值、本人会话和同源改密接口。
 * [OUTPUT]: 双语改密弹窗、逐字段校验、脱敏失败提示与成功后的重新登录跳转。
 * [POS]: 账户安全页，密码只在弹窗打开时输入，关闭即卸载表单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { LockKeyhole, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";

export function ChangePasswordButton() {
  const t = useTranslations("auth");
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return <>
    <Button ref={trigger} variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t("changePassword")}
    </Button>
    {open && <ChangePasswordDialog onClose={() => { setOpen(false); trigger.current?.focus(); }} />}
  </>;
}

function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("auth");
  const account = useTranslations("account");
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<{ id: string; message: string }>();
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState(false);
  const { waiting } = useRetrySeconds(failure?.retryAt);

  useEffect(() => {
    dialog.current?.showModal();
    current.current?.focus();
  }, []);

  function close() {
    if (pending) return;
    dialog.current?.close();
    onClose();
  }

  function invalid(input: HTMLInputElement, message: string) {
    setError({ id: input.id, message });
    input.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || waiting) return;
    const form = event.currentTarget;
    const oldField = current.current!;
    const newField = next.current!;
    const confirmation = confirm.current!;
    setFailure(undefined);
    if (!oldField.value) return invalid(oldField, t("currentPasswordRequired"));
    if (!newField.value) return invalid(newField, t("newPasswordRequired"));
    const bytes = new TextEncoder().encode(newField.value).length;
    if (bytes < 8 || bytes > 256) return invalid(newField, t("passwordHint"));
    if (!confirmation.value) return invalid(confirmation, t("confirmationRequired"));
    if (newField.value !== confirmation.value) return invalid(confirmation, t("mismatch"));

    setError(undefined);
    setPending(true);
    try {
      await browserWrite("/api/auth/password", "POST", { currentPassword: oldField.value, password: newField.value });
      form.reset();
      window.location.replace("/login?passwordChanged=1");
    } catch (cause) {
      form.reset();
      setFailure(asFailure(cause, true));
      setPending(false);
      oldField.focus();
    }
  }

  const fields = [
    { id: "current-password", label: t("currentPassword"), ref: current, autoComplete: "current-password" },
    { id: "password-password", label: t("newPassword"), ref: next, autoComplete: "new-password" },
    { id: "password-confirmation", label: t("confirmPassword"), ref: confirm, autoComplete: "new-password" },
  ];

  return <dialog ref={dialog} aria-labelledby="change-password-title" aria-describedby="change-password-hint"
    onCancel={event => { event.preventDefault(); close(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <header className="flex items-center justify-between gap-3 border-b border-border py-2 pl-4 pr-2">
      <h2 id="change-password-title" className="flex items-center gap-2 font-semibold">
        <LockKeyhole size={18} className="text-primary" aria-hidden />{t("changePassword")}
      </h2>
      <Button size="icon" variant="ghost" aria-label={account("close")} disabled={pending} onClick={close}><X aria-hidden /></Button>
    </header>
    <form aria-labelledby="change-password-title" aria-busy={pending} method="post" noValidate onSubmit={submit}>
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm sm:p-5">
        {fields.map(({ id, label, ref, autoComplete }) => {
          const message = error?.id === id ? error.message : undefined;
          const hint = ref === next ? t("passwordHint") : undefined;
          return <div key={id} className="grid min-w-0 gap-1.5">
            <label htmlFor={id}>{label}</label>
            <input id={id} ref={ref} type="password" className="og-input h-11" required maxLength={256}
              autoComplete={autoComplete} readOnly={pending} aria-invalid={!!message}
              aria-describedby={message || hint ? id + "-help" : undefined}
              onChange={() => { if (message) setError(undefined); }} />
            {message ? <p id={id + "-help"} role="alert" className="text-xs leading-5 text-destructive">{message}</p>
              : hint && <p id={id + "-help"} className="text-xs leading-5 text-muted-foreground">{hint}</p>}
          </div>;
        })}
        <p id="change-password-hint" className="text-xs leading-5 text-[var(--amber)]">{t("changeHint")}</p>
        {failure && <RequestFailure authentication failure={failure} message={failure.status === 401 ? t("rejected") : undefined} />}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button variant="outline" disabled={pending} onClick={close}>{account("cancel")}</Button>
        <Button type="submit" disabled={pending || waiting}>{pending ? t("wait") : t("changePassword")}</Button>
      </footer>
    </form>
  </dialog>;
}
