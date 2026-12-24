/**
 * [INPUT]: 账号密码和保持登录选择、注册确认或当前密码和改密确认。
 * [OUTPUT]: 仅水合后启用的 CSRF 认证请求、脱敏错误及改密后的重新登录跳转。
 * [POS]: 登录、注册和账户安全页面的客户端表单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { FormFailure } from "@/i18n/errors";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { RememberLogin } from "./remember-login";

type Mode = "login" | "register" | "password";
const inputClass = "h-11 w-full min-w-0 border border-border bg-background px-3 text-sm focus:border-primary focus:outline-none";

export function PasswordForm({ mode, enabled = true }: { mode: Mode; enabled?: boolean }) {
  const t = useTranslations("auth");
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [login, setLogin] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const creating = mode !== "login";
  const changing = mode === "password";
  const title = changing ? t("changePassword") : mode === "register" ? t("createAccount") : t("signIn");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const bytes = new TextEncoder().encode(password).length;
    if (bytes < (creating ? 8 : 1) || bytes > 256) { setError(t("passwordSize")); return; }
    if (creating && password !== confirmation) { setError(t("mismatch")); return; }
    const remember = mode === "login" ? new FormData(event.currentTarget).has("remember") : undefined;
    setPending(true);
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const proof = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !proof.data?.token) throw new FormFailure(t("secureError"));
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST", headers: { "content-type": "application/json", "x-csrf-token": proof.data.token },
        body: JSON.stringify(changing ? { currentPassword, password } : { login, password, remember }),
      });
      if (!response.ok) {
        const message = response.status === 401 ? t("rejected") : response.status === 409 ? t("usernameTaken") : response.status === 429 ? t("tooMany") : t("requestError");
        throw new FormFailure(message || t("requestError"));
      }
      if (changing) window.location.replace("/login?passwordChanged=1");
      else window.location.assign("/");
    } catch (cause) { setError(cause instanceof FormFailure ? cause.message : t("requestError")); }
    finally { setPassword(""); setCurrentPassword(""); setConfirmation(""); setPending(false); }
  }

  return <form aria-label={title} method="post" action={`/api/auth/${mode}`} className="space-y-4" onSubmit={submit}>
    {!changing && <div className="space-y-2"><label htmlFor={`${mode}-login`} className="section-label text-muted-foreground">{t("username")}</label>
      <input disabled={!ready || !enabled} className={inputClass} id={`${mode}-login`} autoComplete="username" required maxLength={80} value={login} onChange={event => setLogin(event.target.value)} autoCapitalize="none" spellCheck={false} />
    </div>}
    {changing && <div className="space-y-2"><label htmlFor="current-password" className="section-label text-muted-foreground">{t("currentPassword")}</label>
      <input disabled={!ready || !enabled} className={inputClass} id="current-password" autoComplete="current-password" type="password" required maxLength={256} value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} />
    </div>}
    <div className="space-y-2"><label htmlFor={`${mode}-password`} className="section-label text-muted-foreground">{creating ? t("newPassword") : t("password")}</label>
      <input disabled={!ready || !enabled} className={inputClass} id={`${mode}-password`} autoComplete={creating ? "new-password" : "current-password"} type="password" required maxLength={256} value={password} onChange={event => setPassword(event.target.value)} />
    </div>
    {creating && <div className="space-y-2"><label htmlFor={`${mode}-confirmation`} className="section-label text-muted-foreground">{t("confirmPassword")}</label>
      <input disabled={!ready || !enabled} className={inputClass} id={`${mode}-confirmation`} autoComplete="new-password" type="password" required maxLength={256} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
    </div>}
    {creating && <p className="text-xs leading-5 text-muted-foreground">{t("passwordHint")} {t(changing ? "changeHint" : "registerHint")}</p>}
    {!enabled && <p className="text-xs leading-5 text-muted-foreground">{t("preview")}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {mode === "login" && enabled && <RememberLogin disabled={!ready || pending} />}
    <Button type="submit" disabled={!ready || pending || !enabled} className="h-11 w-full text-sm">{pending ? t("wait") : title}</Button>
  </form>;
}
