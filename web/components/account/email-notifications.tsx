/**
 * [INPUT]: 本人收件地址、通知开关、邮箱验证及系统发信状态。
 * [OUTPUT]: 申请和重发验证码、确认邮箱、修改收件地址、停用邮件通知及按需打开管理员系统邮箱页。
 * [POS]: 个人设置的邮件通知渠道，仅写入当前账号，不影响站内收件箱。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Mail } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { EmailPreferences } from "@/lib/mail";

const endpoint = "/api/account/notifications";
const field = "block h-11 min-w-0 w-full border border-border bg-background px-3 text-sm hover:border-primary";

export function EmailNotifications({ initial, admin }: { initial: EmailPreferences; admin: boolean }) {
  const t = useTranslations("notifications.email");
  const [settings, setSettings] = useState(initial);
  const [email, setEmail] = useState(initial.email);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const { enabled, verified, available } = settings;
  const dirty = email.trim() !== settings.email;
  const verification = enabled && !verified && !dirty;
  const disabled = pending || !ready;
  useEffect(() => { setReady(true); }, []);

  async function update(action: "enable" | "disable" | "verify") {
    if (disabled) return;
    setNotice("");
    setFailure("");
    setPending(true);
    try {
      const next = action === "verify"
        ? await browserWrite<EmailPreferences>(endpoint + "/verify", "POST", { code })
        : await browserWrite<EmailPreferences>(endpoint, "PATCH", {
          email: action === "disable" ? settings.email : email.trim(), enabled: action === "enable",
        });
      setSettings(next);
      setEmail(next.email);
      setCode("");
      setNotice(!next.enabled ? "disabled" : next.verified ? "enabled" : "queued");
    } catch (error) {
      const kind = error instanceof WriteFailure ? error.kind : "unavailable";
      if (kind === "forbidden") setFailure("forbidden");
      else if (kind === "invalid" || kind === "conflict") setFailure(action === "verify" ? "invalidCode" : "invalidAddress");
      else setFailure("failure");
    } finally { setPending(false); }
  }

  return <section className="panel text-sm" aria-labelledby="email-heading">
    <header className="panel-heading">
      <h2 id="email-heading" className="section-label"><Mail aria-hidden />{t("title")}</h2>
      <span className={available && enabled && verified ? "text-xs text-primary" : "text-xs text-muted-foreground"}>
        {t(!available ? "unavailable" : !enabled ? "off" : verified ? "on" : "pending")}
      </span>
    </header>
    <div className="grid min-w-0 gap-4 p-4 sm:p-5">
      <p className="max-w-xl text-[13px] leading-6 text-muted-foreground">{t("description")}</p>
      {!available && <div className="min-w-0 space-y-2 text-[13px] leading-6">
        <p>{t("setup")}</p>
        {admin && <Link className="terminal-link inline-flex min-h-10 items-center" href="/admin/mail" prefetch={false}>{t("configure")}</Link>}
        {settings.email && <p className="text-muted-foreground [overflow-wrap:anywhere]">{settings.email}</p>}
      </div>}
      {available && <form className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]" onSubmit={event => {
        event.preventDefault();
        if (!enabled || dirty) void update("enable");
      }}>
        <label className="grid min-w-0 gap-2">{t("address")}
          <input type="email" required maxLength={254} autoComplete="email" disabled={disabled} placeholder="you@example.org" className={field}
            value={email} onChange={event => { setEmail(event.target.value); setFailure(""); setNotice(""); }} />
        </label>
        {(!enabled || dirty) && <Button className="h-11" type="submit" disabled={disabled}>
          {t(!dirty && verified ? "enable" : "request")}
        </Button>}
      </form>}
      {available && verification && <form className="grid min-w-0 gap-3 border-t border-border pt-4" onSubmit={event => {
        event.preventDefault();
        void update("verify");
      }}>
        <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{t("confirm", { email: settings.email })}</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-0 gap-2">{t("code")}
            <input className={field + " max-w-48 tracking-widest"} type="text" inputMode="numeric" autoComplete="one-time-code"
              required maxLength={6} pattern="[0-9]{6}" disabled={disabled} value={code} onChange={event => { setCode(event.target.value); setFailure(""); }} />
          </label>
          <Button className="h-11" type="submit" disabled={disabled}><Check aria-hidden />{t("verify")}</Button>
          <Button variant="ghost" className="h-11" type="button" disabled={disabled} onClick={() => update("enable")}>{t("resend")}</Button>
        </div>
      </form>}
      {dirty && enabled && <p className="text-xs leading-5 text-[var(--amber)]">{t("replace")}</p>}
      {failure && <p role="alert" className="text-xs leading-5 text-destructive">{t(failure)}</p>}
      <p role="status" className="text-xs leading-5 text-primary empty:hidden">{pending ? t("updating") : notice ? t(notice) : ""}</p>
    </div>
    {enabled && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4 sm:px-5">
      <p className="text-xs leading-5 text-muted-foreground">{t("inbox")}</p>
      <Button variant="outline" type="button" disabled={disabled} onClick={() => update("disable")}>{t("disable")}</Button>
    </div>}
  </section>;
}
