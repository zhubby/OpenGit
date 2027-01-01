/**
 * [INPUT]: 已脱敏的系统邮箱配置、管理员输入的 SMTP 参数和单个测试收件地址。
 * [OUTPUT]: 展示已保存的发信状态，在弹窗中编辑 SMTP 参数，独立使用已启用的配置发送测试邮件。
 * [POS]: 系统配置的邮箱分区，关闭弹窗即卸载草稿和密码，测试请求只向同源 Admin BFF 提交收件地址。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mail, Pencil, Save, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { Select } from "@/components/ui/select";
import { asFailure, browserWrite } from "@/lib/api/browser-write";
import type { MailSecurity, MailSettings } from "@/lib/mail";

const field = "block h-11 w-full min-w-0 border border-border bg-background px-3 text-sm hover:border-primary";
const ports = { starttls: "587", tls: "465", local: "25" };

export function MailSettingsForm({ initial, demo }: { initial: MailSettings; demo: boolean }) {
  const t = useTranslations("admin.mail");
  const [saved, setSaved] = useState(initial);
  const admin = useTranslations("admin");
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [testError, setTestError] = useState("");
  const testDisabled = demo || !ready || !saved.enabled || sending || open;
  useEffect(() => { setReady(true); }, []);

  function close(next?: MailSettings) {
    if (next) {
      setSaved(next);
      setTestError("");
    }
    setOpen(false);
    trigger.current?.focus();
  }

  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (testDisabled || !recipient.trim()) return;
    setSending(true);
    setTestError("");
    try {
      const result = await browserWrite<{ sent: boolean }>("/api/admin/mail/test", "POST", { recipient: recipient.trim() });
      if (result?.sent === true) notify.success(t("testSent"));
      else setTestError("testUnconfirmed");
    } catch (error) {
      const { status, kind, uncertain } = asFailure(error, true);
      if (status === 429) setTestError("testRateLimit");
      else if (kind === "forbidden") setTestError("testForbidden");
      else if (kind === "invalid") setTestError("testInvalid");
      else if (uncertain) setTestError("testUnconfirmed");
      else setTestError("testFailure");
    } finally { setSending(false); }
  }

  return <>
    <section className="panel flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5" aria-labelledby="smtp-heading">
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="smtp-heading" className="flex items-center gap-2 text-sm font-semibold">
            <Mail size={17} className="text-primary" aria-hidden />{t("smtp")}
          </h2>
          <span className={saved.enabled ? "text-xs text-primary" : "text-xs text-muted-foreground"}>{t(saved.enabled ? "active" : "inactive")}</span>
        </div>
        <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
          {saved.sender && saved.host
            ? <>{saved.sender} · {saved.host}:{saved.port} · {saved.security === "local" ? t("local") : saved.security.toUpperCase()}</>
            : admin("not_configured")}
        </p>
      </div>
      <Button ref={trigger} variant="outline" aria-haspopup="dialog" disabled={!ready || sending} onClick={() => setOpen(true)}>
        <Pencil aria-hidden />{t("edit")}
      </Button>
    </section>
    {open && <MailSettingsDialog saved={saved} demo={demo} onClose={close} />}
    <form className="panel mt-5 w-full text-sm" aria-labelledby="test-email-heading" onSubmit={sendTest} autoComplete="off">
      <header className="panel-heading">
        <h2 className="section-label" id="test-email-heading"><Send aria-hidden />{t("testTitle")}</h2>
      </header>
      <div className="grid min-w-0 gap-4 p-4 sm:p-5">
        <p className="text-xs leading-5 text-muted-foreground" id="test-email-help">
          {t(!saved.enabled && !demo ? "testDisabled" : "testHelp")}
        </p>
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="grid min-w-0 gap-2">{t("recipient")}
            <input type="email" required maxLength={254} className={field} placeholder="you@example.org" disabled={testDisabled}
              aria-describedby="test-email-help" value={recipient} onChange={event => { setRecipient(event.target.value); setTestError(""); }} />
          </label>
          <Button type="submit" variant="outline" className="h-11" disabled={testDisabled || !recipient.trim()}>
            <Send aria-hidden />{t(sending ? "sending" : "sendTest")}
          </Button>
        </div>
        {testError && <p role="alert" className="text-xs leading-5 text-destructive">{t(testError)}</p>}
      </div>
    </form>
  </>;
}

function MailSettingsDialog({ saved, demo, onClose }: {
  saved: MailSettings; demo: boolean; onClose: (next?: MailSettings) => void;
}) {
  const t = useTranslations("admin.mail");
  const account = useTranslations("account");
  const dialog = useRef<HTMLDialogElement>(null);
  const senderInput = useRef<HTMLInputElement>(null);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [host, setHost] = useState(saved.host);
  const [port, setPort] = useState(String(saved.port));
  const [security, setSecurity] = useState(saved.security);
  const [sender, setSender] = useState(saved.sender);
  const [username, setUsername] = useState(saved.username);
  const [pending, setPending] = useState(false);
  const [passwordEntered, setPasswordEntered] = useState(false);
  const [result, setResult] = useState<"invalid" | "forbidden" | "failure" | "">("");
  const password = useRef<HTMLInputElement>(null);
  const local = security === "local";
  const sameServer = saved.host === host.trim() && saved.port === Number(port)
    && saved.username === username.trim() && saved.security === security;
  const reusable = sameServer && saved.hasPassword;
  const dirty = !sameServer || enabled !== saved.enabled || sender.trim() !== saved.sender || passwordEntered;
  const disabled = demo || pending;

  useEffect(() => {
    dialog.current?.showModal();
    senderInput.current?.focus();
  }, []);

  function close() {
    if (pending) return;
    dialog.current?.close();
    onClose();
  }

  function changeSecurity(next: MailSecurity) {
    if (port === ports[security]) setPort(ports[next]);
    if (next === "local") {
      setUsername("");
      setHost("127.0.0.1");
    } else if (local) setHost("");
    setSecurity(next);
    setPasswordEntered(false);
    setResult("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setPending(true);
    setResult("");
    try {
      const next = await browserWrite<MailSettings>("/api/admin/mail", "PATCH", {
        enabled, host: host.trim(), port: Number(port), security, sender: sender.trim(),
        username: username.trim(), password: password.current?.value ?? "",
      });
      dialog.current?.close();
      onClose(next);
      notify.success(t("saved"));
    } catch (error) {
      const { kind } = asFailure(error);
      setResult(kind === "forbidden" ? "forbidden" : kind === "invalid" || kind === "conflict" ? "invalid" : "failure");
    } finally {
      if (password.current) password.current.value = "";
      setPasswordEntered(false);
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="smtp-dialog-title"
    onCancel={event => { event.preventDefault(); close(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(46rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <header className="flex items-center justify-between gap-3 border-b border-border py-2 pl-4 pr-2">
      <h2 id="smtp-dialog-title" className="flex items-center gap-2 font-semibold">
        <Mail size={18} className="text-primary" aria-hidden />{t("smtp")}
      </h2>
      <Button size="icon" variant="ghost" aria-label={account("close")} disabled={pending} onClick={close}><X aria-hidden /></Button>
    </header>
    <form method="post" className="text-sm" aria-busy={pending} onSubmit={save} onChange={() => setResult("")} autoComplete="off">
      <fieldset disabled={disabled} className="grid min-w-0 gap-x-4 gap-y-5 p-4 sm:p-5 md:grid-cols-2">
        <label className="col-span-full flex min-h-8 items-center gap-3 font-semibold">
          <input type="checkbox" className="size-4 accent-primary" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
          {t("enable")}
        </label>
        <label className="col-span-full grid min-w-0 gap-2">{t("sender")}
          <input ref={senderInput} type="email" className={field} placeholder="opengit@example.org" maxLength={254} required
            value={sender} onChange={event => setSender(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-2">{t("host")}
          <input className={field} placeholder="smtp.example.org" maxLength={253} required value={host}
            onChange={event => { setHost(event.target.value); setPasswordEntered(false); }} />
        </label>
        <div className="grid min-w-0 gap-x-4 gap-y-5 min-[480px]:grid-cols-[minmax(0,1fr)_7rem]">
          <Select<MailSecurity> inline label={t("security")} value={security} disabled={disabled}
            options={[{ value: "starttls", label: "STARTTLS" }, { value: "tls", label: "TLS" }, { value: "local", label: t("local") }]} onChange={changeSecurity} />
          <label className="grid min-w-0 gap-2">{t("port")}
            <input className={field} type="number" min={1} max={65535} required value={port}
              onChange={event => { setPort(event.target.value); setPasswordEntered(false); }} />
          </label>
        </div>
        {local ? <p className="col-span-full text-xs leading-5 text-[var(--amber)]">{t("localHelp")}</p> : <>
          <label className="grid min-w-0 gap-2">{t("username")}
            <input className={field} maxLength={256} autoComplete="off" value={username}
              onChange={event => { setUsername(event.target.value); setPasswordEntered(false); }} />
          </label>
          <label className="grid min-w-0 gap-2">{t("password")}
            <input key={JSON.stringify([host, port, security, username])} ref={password} className={field}
              type="password" autoComplete="new-password" maxLength={1024} aria-describedby="smtp-auth-help"
              onChange={event => setPasswordEntered(!!event.target.value)}
              required={!!username.trim() && !reusable} placeholder={reusable ? t("retained") : ""} />
          </label>
          <p id="smtp-auth-help" className="col-span-full -mt-2 text-xs leading-5 text-muted-foreground">{t(reusable ? "passwordHelp" : "authHelp")}</p>
        </>}
      </fieldset>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4 sm:px-5">
        <div className="mr-auto min-w-0 text-xs leading-5">
          {demo && <p className="text-[var(--amber)]">{t("preview")}</p>}
          {result ? <p role="alert" className="text-destructive">{t(result)}</p>
            : dirty && saved.enabled && <p className="text-muted-foreground">{t("testUnsaved")}</p>}
        </div>
        <Button variant="outline" disabled={pending} onClick={close}>{account("cancel")}</Button>
        <Button type="submit" disabled={disabled}><Save aria-hidden />{t(pending ? "saving" : "save")}</Button>
      </footer>
    </form>
  </dialog>;
}
