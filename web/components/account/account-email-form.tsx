/**
 * [INPUT]: 本人账号邮箱与服务端分配的占位状态。
 * [OUTPUT]: 修改登录和 Git 提交匹配邮箱，展示失败请求标识，响应丢失后只读核对本人地址。
 * [POS]: 个人资料中的私有邮箱表单，写入前校验地址并获取 CSRF 证明。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Mail } from "lucide-react";
import { accountEmail, projectAccountEmail, type AccountEmail } from "@/lib/account/email";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { readResource } from "@/lib/api/recovery";
import { browserWrite, asFailure, type WriteFailure } from "@/lib/api/browser-write";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";

export function AccountEmailForm({ initial }: { initial: AccountEmail }) {
  const t = useTranslations("account");
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.email);
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<WriteFailure>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [different, setDifferent] = useState(false);
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const [feedback, setFeedback] = useState<"emailInvalid" | "emailConflict" | "emailSaveFailure" | "">("");
  useEffect(() => setReady(true), []);
  const disabled = !ready || pending || unconfirmed || waiting;
  const unchanged = draft.trim().toLowerCase() === saved.email;

  function fail(problem: WriteFailure) {
    if (problem.kind === "forbidden" && problem.code !== "CSRF_REQUIRED") {
      setDraft("");
      setSaved({ email: "", placeholder: false });
    }
    setFailure(problem);
  }
  async function check() {
    if (!unconfirmed || pending || waiting) return;
    setPending(true);
    try {
      const current = projectAccountEmail(await readResource<AccountEmail>("/api/account/email"));
      setSaved(current);
      setFailure(undefined);
      setUnconfirmed(false);
      if (current.email === accountEmail(draft)) {
        setDraft(current.email);
        notify.success(t("emailSaved"));
      } else setDifferent(true);
    } catch (error) { fail(asFailure(error)); }
    finally { setPending(false); }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || unchanged) return;
    setFailure(undefined);
    setDifferent(false);
    const email = accountEmail(draft);
    if (!email) { setFeedback("emailInvalid"); return; }
    setFeedback("");
    setPending(true);
    try {
      const value = projectAccountEmail(await browserWrite<AccountEmail>("/api/account/email", "PATCH", { email }));
      if (value.email !== email) throw new Error();
      setSaved(value);
      setDraft(value.email);
      notify.success(t("emailSaved"));
    } catch (error) {
      const problem = asFailure(error, true);
      fail(problem);
      setUnconfirmed(problem.uncertain);
      const kind = problem.kind;
      setFeedback(problem.uncertain ? "" : kind === "conflict" ? "emailConflict" : kind === "invalid" ? "emailInvalid" : "emailSaveFailure");
    } finally { setPending(false); }
  }

  if (failure?.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") return <RequestFailure failure={failure} />;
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
          onChange={event => { setDraft(event.target.value); setFeedback(""); setFailure(undefined); setDifferent(false); }} />
        <Button className="h-11" type="submit" disabled={disabled || unchanged}>{pending ? t("saving") : t("saveEmail")}</Button>
      </div>
      {failure ? <RequestFailure failure={failure} message={feedback && t(feedback)} /> : feedback && <p role="alert" className="text-xs text-destructive">{t(feedback)}</p>}
      {unconfirmed && <Button variant="outline" disabled={pending || waiting} onClick={check}>{t("checkEmail")}</Button>}
      {different && <p role="status" className="break-all text-xs">{t("differentEmail", { email: saved.email })}</p>}
    </form>
  </section>;
}
