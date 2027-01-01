/**
 * [INPUT]: 已脱敏的系统邮箱配置、管理员输入的 SMTP 参数和单个测试收件地址。
 * [OUTPUT]: 保存发信配置、使用已启用的配置发送测试邮件和反馈结果，保存后清空密码。
 * [POS]: 系统邮箱的两个独立表单，测试请求只向同源 Admin BFF 提交收件地址。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mail, Save, Send } from "lucide-react";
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
  const [enabled, setEnabled] = useState(initial.enabled);
  const [host, setHost] = useState(initial.host);
  const [port, setPort] = useState(String(initial.port));
  const [security, setSecurity] = useState(initial.security);
  const [sender, setSender] = useState(initial.sender);
  const [username, setUsername] = useState(initial.username);
  const [pending, setPending] = useState<"save" | "test" | "">("");
  const [recipient, setRecipient] = useState("");
  const [testError, setTestError] = useState("");
  const [passwordEntered, setPasswordEntered] = useState(false);
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<"invalid" | "forbidden" | "failure" | "">("");
  const password = useRef<HTMLInputElement>(null);
  const local = security === "local";
  const sameServer = saved.host === host.trim() && saved.port === Number(port)
    && saved.username === username.trim() && saved.security === security;
  const reusable = sameServer && saved.hasPassword;
  const dirty = !sameServer || enabled !== saved.enabled || sender.trim() !== saved.sender || passwordEntered;
  const disabled = demo || !!pending || !ready;
  const testDisabled = disabled || !saved.enabled || dirty;
  useEffect(() => { setReady(true); }, []);

  function changeSecurity(next: MailSecurity) {
    if (port === ports[security]) setPort(ports[next]);
    if (next === "local") {
      setUsername("");
      setHost("127.0.0.1");
    } else if (local) setHost("");
    setSecurity(next);
    setPasswordEntered(false);
    setTestError("");
    setResult("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setPending("save");
    setTestError("");
    setResult("");
    try {
      const next = await browserWrite<MailSettings>("/api/admin/mail", "PATCH", {
        enabled, host: host.trim(), port: Number(port), security, sender: sender.trim(),
        username: username.trim(), password: password.current?.value ?? "",
      });
      setSaved(next);
      setHost(next.host);
      setPort(String(next.port));
      setSender(next.sender);
      setUsername(next.username);
      setEnabled(next.enabled);
      notify.success(t("saved"));
    } catch (error) {
      const { kind } = asFailure(error);
      setResult(kind === "forbidden" ? "forbidden" : kind === "invalid" || kind === "conflict" ? "invalid" : "failure");
    } finally {
      if (password.current) password.current.value = "";
      setPasswordEntered(false);
      setPending("");
    }
  }

  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (testDisabled || !recipient.trim()) return;
    setPending("test");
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
    } finally { setPending(""); }
  }

  const settingsForm = <form className="panel w-full text-sm" onSubmit={save} onChange={() => { setResult(""); setTestError(""); }} autoComplete="off">
    <header className="panel-heading">
      <h2 className="section-label"><Mail aria-hidden />{t("smtp")}</h2>
      <span className={saved.enabled ? "text-xs text-primary" : "text-xs text-muted-foreground"}>{t(saved.enabled ? "active" : "inactive")}</span>
    </header>
    <fieldset disabled={disabled} className="grid min-w-0 gap-5 p-4 sm:p-5">
      <label className="flex min-h-8 items-center gap-3 font-semibold">
        <input type="checkbox" className="size-4 accent-primary" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
        {t("enable")}
      </label>
      <label className="grid min-w-0 gap-2">{t("sender")}
        <input type="email" className={field} placeholder="opengit@example.org" maxLength={254} required
          value={sender} onChange={event => setSender(event.target.value)} />
      </label>
      <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
        <Select<MailSecurity> label={t("security")} value={security} disabled={disabled}
          options={[{ value: "starttls", label: "STARTTLS" }, { value: "tls", label: "TLS" }, { value: "local", label: t("local") }]} onChange={changeSecurity} />
        <label className="grid min-w-0 gap-2">{t("host")}
          <input className={field} placeholder="smtp.example.org" maxLength={253} required value={host}
            onChange={event => { setHost(event.target.value); setPasswordEntered(false); }} />
        </label>
        <label className="grid min-w-0 gap-2">{t("port")}
          <input className={field} type="number" min={1} max={65535} required value={port}
            onChange={event => { setPort(event.target.value); setPasswordEntered(false); }} />
        </label>
      </div>
      {local ? <p className="text-xs leading-5 text-[var(--amber)]">{t("localHelp")}</p> : <>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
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
        </div>
        <p id="smtp-auth-help" className="-mt-2 text-xs leading-5 text-muted-foreground">{t(reusable ? "passwordHelp" : "authHelp")}</p>
      </>}
    </fieldset>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4 sm:px-5">
      <div className="min-w-0 text-xs leading-5">
        {demo && <p className="text-[var(--amber)]">{t("preview")}</p>}
        {result && <p role="alert" className="text-destructive">{t(result)}</p>}
      </div>
      <Button type="submit" className="h-11" disabled={disabled}><Save aria-hidden />{t(pending === "save" ? "saving" : "save")}</Button>
    </div>
  </form>;

  const testForm = <form className="panel mt-5 w-full text-sm" aria-labelledby="test-email-heading" onSubmit={sendTest} autoComplete="off">
    <header className="panel-heading">
      <h2 className="section-label" id="test-email-heading"><Send aria-hidden />{t("testTitle")}</h2>
    </header>
    <div className="grid min-w-0 gap-4 p-4 sm:p-5">
      <p className="text-xs leading-5 text-muted-foreground" id="test-email-help">
        {t(dirty ? "testUnsaved" : !saved.enabled && !demo ? "testDisabled" : "testHelp")}
      </p>
      <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <label className="grid min-w-0 gap-2">{t("recipient")}
          <input type="email" required maxLength={254} className={field} placeholder="you@example.org" disabled={testDisabled}
            aria-describedby="test-email-help" value={recipient} onChange={event => { setRecipient(event.target.value); setTestError(""); }} />
        </label>
        <Button type="submit" variant="outline" className="h-11" disabled={testDisabled || !recipient.trim()}>
          <Send aria-hidden />{t(pending === "test" ? "sending" : "sendTest")}
        </Button>
      </div>
      {testError && <p role="alert" className="text-xs leading-5 text-destructive">{t(testError)}</p>}
    </div>
  </form>;

  return <>{settingsForm}{testForm}</>;
}
