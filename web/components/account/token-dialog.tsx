/**
 * [INPUT]: 创建个人令牌或撤销指定令牌的操作、表单草稿和同源接口响应。
 * [OUTPUT]: 双语弹窗、一次性明文与复制反馈、撤销确认和可核对的错误提示。
 * [POS]: 访问令牌面板的临时表单，明文仅在成功弹窗存续期间保留。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { Select } from "@/components/ui/select";
import { tokenNameLimit, type CreatedToken, type TokenSpec, type TokenSummary } from "@/lib/account/tokens";
import { asFailure, browserWrite, type WriteFailure } from "@/lib/api/browser-write";

export type TokenAction = { kind: "create" } | { kind: "revoke"; id: string; name: string };
const endpoint = "/api/account/tokens";
const day = 86400;
const input = "block min-h-11 w-full min-w-0 border border-border bg-background px-3 py-2.5 text-sm";

export function TokenDialog({ action, demo, onClose, onCreated, onRevoked }: {
  action: TokenAction;
  demo: boolean;
  onClose: () => void;
  onCreated: (summary: TokenSummary) => void;
  onRevoked: (id: string) => void;
}) {
  const t = useTranslations("account.tokens");
  const account = useTranslations("account");
  const common = useTranslations("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const secretField = useRef<HTMLTextAreaElement>(null);
  const [expiration, setExpiration] = useState("30");
  const [seconds, setSeconds] = useState("");
  const [secret, setSecret] = useState("");
  const [copyState, setCopyState] = useState<"copied" | "failed" | null>(null);
  const [invalid, setInvalid] = useState<"name" | "seconds" | null>(null);
  const [failure, setFailure] = useState<WriteFailure | null>(null);
  const [pending, setPending] = useState(false);
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const blocked = pending || !!failure?.uncertain;
  const revoke = action.kind === "revoke";
  const title = t(secret ? "created" : revoke ? "confirmRevoke" : "new");

  useEffect(() => {
    dialog.current?.showModal();
    nameField.current?.focus();
  }, []);
  useEffect(() => {
    if (secret) secretField.current?.focus();
  }, [secret]);

  function closeDialog() {
    dialog.current?.close();
    // 原生 close 事件会延后触发，关闭时同步卸载明文和表单。
    onClose();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopyState("copied");
    } catch {
      secretField.current?.select();
      setCopyState("failed");
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (demo || blocked || waiting || secret) return;
    const name = nameField.current?.value.trim() ?? "";
    const ttl = expiration === "custom" ? seconds.trim() : String(Number(expiration) * day);
    setFailure(null);
    if (!revoke && !name) {
      nameField.current?.focus();
      return setInvalid("name");
    }
    if (!revoke && (!/^[1-9]\d{0,7}$/.test(ttl) || Number(ttl) > 365 * day)) return setInvalid("seconds");
    setInvalid(null);
    setPending(true);
    try {
      if (action.kind === "revoke") {
        await browserWrite(endpoint + "?id=" + encodeURIComponent(action.id), "DELETE", undefined);
        closeDialog();
        onRevoked(action.id);
        notify.success(t("revoked"));
      } else {
        // 完整个人令牌不额外限制本人已有权限，服务令牌仍由独立调用方指定范围。
        const fields = { name, repo: "", role: "5", service: false, scopes: [] };
        const result = await browserWrite<CreatedToken>(endpoint, "POST", { ...fields, ttl } satisfies TokenSpec);
        if (!result.token || !result.id || !Number(result.expires)) throw new Error("Invalid token response.");
        onCreated({ ...fields, id: result.id, expires: result.expires, lastUsed: "0" });
        setSecret(result.token);
      }
    } catch (error) {
      setFailure(asFailure(error, true));
    } finally {
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!pending) closeDialog(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <header className="flex items-center justify-between gap-3 border-b border-border py-2 pl-4 pr-2">
      <h2 id={heading} className="flex items-center gap-2 font-semibold">
        {revoke ? <Trash2 size={18} className="text-destructive" aria-hidden /> : <KeyRound size={18} className="text-primary" aria-hidden />}
        {title}
      </h2>
      <Button size="icon" variant="ghost" aria-label={account("close")} disabled={pending} onClick={closeDialog}><X aria-hidden /></Button>
    </header>
    {secret ? <>
      <div className="grid min-w-0 grid-cols-1 gap-3 p-4 text-sm">
        <p className="leading-6">{t("saveNow")}</p>
        <div className="grid min-w-0 gap-2">
          <label htmlFor={heading + "-secret"}>{t("secret")}</label>
          <textarea id={heading + "-secret"} ref={secretField} readOnly rows={3} autoComplete="off" spellCheck={false}
            className={input + " resize-none break-all font-mono select-all"} value={secret} onFocus={e => e.currentTarget.select()} />
        </div>
        {copyState === "failed" && <p role="alert" className="text-xs text-destructive">{t("copyFailed")}</p>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button variant="outline" onClick={copy}>
          {copyState === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">{t(copyState === "copied" ? "copied" : "copy")}</span>
        </Button>
        <Button onClick={closeDialog}>{t("done")}</Button>
      </footer>
    </> : <form method="post" autoComplete="off" noValidate onSubmit={submit}>
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm">
        {action.kind === "revoke" ? <>
          <div className="grid gap-1 border-l-2 border-destructive pl-3 [overflow-wrap:anywhere]">
            <strong>{action.name}</strong>
            <code className="text-xs text-muted-foreground">{action.id}</code>
          </div>
          <p className="leading-6">{t("revokeWarning")}</p>
        </> : <>
          <label className="grid min-w-0 gap-2">{t("name")}
            <input ref={nameField} className={input} placeholder={t("example")} maxLength={tokenNameLimit} required
              disabled={blocked} aria-invalid={invalid === "name"} onChange={() => setInvalid(null)} />
          </label>
          {invalid === "name" && <p role="alert" className="-mt-2 text-xs text-destructive">{t("invalidName")}</p>}
          <Select inline label={t("expiration")} value={expiration} disabled={blocked}
            onChange={value => { setExpiration(value); setInvalid(null); }}
            options={[...[7, 30, 90, 365].map(days => ({ value: String(days), label: t("days", { days }) })),
              { value: "custom", label: t("custom") }]} />
          {expiration === "custom" && <label className="grid min-w-0 gap-2">{t("seconds")}
            <input className={input} inputMode="numeric" value={seconds} required disabled={blocked}
              placeholder={t("secondsExample")} aria-invalid={invalid === "seconds"}
              onChange={e => { setSeconds(e.target.value); setInvalid(null); }} />
          </label>}
          {invalid === "seconds" && <p role="alert" className="-mt-2 text-xs text-destructive">{t("invalidSeconds")}</p>}
          <p className="text-xs leading-5 text-muted-foreground">{t("permissions")}</p>
          {demo && <p className="text-xs text-[var(--amber)]">{t("demo")}</p>}
        </>}
        {failure && <RequestFailure failure={failure} message={failure.kind === "invalid" && !revoke ? t("invalid") : undefined} />}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button variant="outline" disabled={pending} onClick={closeDialog}>{account("cancel")}</Button>
        {failure?.uncertain ? <Button disabled={waiting} onClick={() => window.location.reload()}>{common("refresh")}</Button> :
          <Button type="submit" variant={revoke ? "destructive" : "default"} disabled={demo || pending || waiting}>
            {revoke ? t(pending ? "revoking" : "confirmRevoke") : t(pending ? "creating" : "create")}
          </Button>}
      </footer>
    </form>}
  </dialog>;
}
