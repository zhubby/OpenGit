/**
 * [INPUT]: 已脱敏的系统邮箱配置与管理员输入的 SMTP 参数。
 * [OUTPUT]: 发信开关、传输安全、认证配置与保存回执，密码在提交后清空。
 * [POS]: 管理员系统邮箱表单，仅向同源 Admin BFF 写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mail, Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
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
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<"saved" | "invalid" | "forbidden" | "failure" | "">("");
  const password = useRef<HTMLInputElement>(null);
  const local = security === "local";
  const reusable = saved.hasPassword && saved.host === host.trim() && saved.port === Number(port)
    && saved.username === username.trim() && saved.security === security;
  const disabled = demo || pending || !ready;
  useEffect(() => { setReady(true); }, []);

  function changeSecurity(next: MailSecurity) {
    if (port === ports[security]) setPort(ports[next]);
    if (next === "local") {
      setUsername("");
      setHost("127.0.0.1");
    } else if (local) setHost("");
    setSecurity(next);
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
      setSaved(next);
      setHost(next.host);
      setPort(String(next.port));
      setSender(next.sender);
      setUsername(next.username);
      setEnabled(next.enabled);
      setResult("saved");
    } catch (error) {
      const kind = error instanceof WriteFailure ? error.kind : "unavailable";
      setResult(kind === "forbidden" ? "forbidden" : kind === "invalid" || kind === "conflict" ? "invalid" : "failure");
    } finally {
      if (password.current) password.current.value = "";
      setPending(false);
    }
  }

  return <form className="panel max-w-3xl text-sm" onSubmit={save} onChange={() => setResult("")} autoComplete="off">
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
          <input className={field} placeholder="smtp.example.org" maxLength={253} required value={host} onChange={event => setHost(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-2">{t("port")}
          <input className={field} type="number" min={1} max={65535} required value={port} onChange={event => setPort(event.target.value)} />
        </label>
      </div>
      {local ? <p className="text-xs leading-5 text-[var(--amber)]">{t("localHelp")}</p> : <>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <label className="grid min-w-0 gap-2">{t("username")}
            <input className={field} maxLength={256} autoComplete="off" value={username} onChange={event => setUsername(event.target.value)} />
          </label>
          <label className="grid min-w-0 gap-2">{t("password")}
            <input key={JSON.stringify([host, port, security, username])} ref={password} className={field}
              type="password" autoComplete="new-password" maxLength={1024} aria-describedby="smtp-auth-help"
              required={!!username.trim() && !reusable} placeholder={reusable ? t("retained") : ""} />
          </label>
        </div>
        <p id="smtp-auth-help" className="-mt-2 text-xs leading-5 text-muted-foreground">{t(reusable ? "passwordHelp" : "authHelp")}</p>
      </>}
    </fieldset>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4 sm:px-5">
      <div className="min-w-0 text-xs leading-5">
        {demo && <p className="text-[var(--amber)]">{t("preview")}</p>}
        {result === "saved" && <p role="status" className="text-primary">{t("saved")}</p>}
        {result && result !== "saved" && <p role="alert" className="text-destructive">{t(result)}</p>}
      </div>
      <Button type="submit" className="h-11" disabled={disabled}><Save aria-hidden />{t(pending ? "saving" : "save")}</Button>
    </div>
  </form>;
}
