/**
 * [INPUT]: 本人账号邮箱与服务端分配的占位状态。
 * [OUTPUT]: 修改登录和 Git 提交匹配邮箱，保留独立通知设置。
 * [POS]: 个人资料中的私有邮箱表单，写入前校验地址并获取 CSRF 证明。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Mail } from "lucide-react";
import { accountEmail, type AccountEmail } from "@/lib/account/email";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Button } from "@/components/ui/button";

export function AccountEmailForm({ initial }: { initial: AccountEmail }) {
  const t = useTranslations("account");
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.email);
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [feedback, setFeedback] = useState<"emailSaved" | "emailInvalid" | "emailConflict" | "emailSaveFailure" | "">("");
  useEffect(() => setReady(true), []);
  const disabled = !ready || pending;
  const unchanged = draft.trim().toLowerCase() === saved.email;

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || unchanged) return;
    const email = accountEmail(draft);
    if (!email) { setFeedback("emailInvalid"); return; }
    setFeedback("");
    setPending(true);
    try {
      const value = await browserWrite<AccountEmail>("/api/account/email", "PATCH", { email });
      setSaved(value);
      setDraft(value.email);
      setFeedback("emailSaved");
    } catch (error) {
      const kind = error instanceof WriteFailure ? error.kind : "unavailable";
      setFeedback(kind === "conflict" ? "emailConflict" : kind === "invalid" ? "emailInvalid" : "emailSaveFailure");
    } finally { setPending(false); }
  }

  return <section className="panel min-w-0" aria-labelledby="account-email-heading">
    <header className="panel-heading">
      <h2 id="account-email-heading" className="section-label"><Mail aria-hidden />{t("accountEmail")}</h2>
    </header>
    <form onSubmit={save} className="grid min-w-0 gap-3 p-4 text-sm sm:p-5">
      <p id="account-email-help" className="max-w-2xl text-[13px] leading-6 text-muted-foreground">{t("accountEmailHelp")}</p>
      {saved.placeholder && <p className="text-xs leading-5 text-[var(--amber)]">{t("placeholderEmail")}</p>}
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required maxLength={254} disabled={disabled}
          aria-labelledby="account-email-heading" aria-describedby="account-email-help" value={draft}
          className="h-11 w-full min-w-0 border border-border bg-background px-3 focus:border-primary focus:outline-none"
          onChange={event => { setDraft(event.target.value); setFeedback(""); }} />
        <Button className="h-11" type="submit" disabled={disabled || unchanged}>{pending ? t("saving") : t("saveEmail")}</Button>
      </div>
      {feedback && <p className={feedback === "emailSaved" ? "text-xs text-primary" : "text-xs text-destructive"}
        role={feedback === "emailSaved" ? "status" : "alert"}>{t(feedback)}</p>}
    </form>
  </section>;
}
