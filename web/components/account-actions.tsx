/**
 * [INPUT]: 邮箱验证、找回密码或重置密码的短期令牌与表单值。
 * [OUTPUT]: 同源 CSRF 请求、令牌重置、验证邮件补发入口及成功或失败状态。
 * [POS]: 1.15 公开账号安全页面共用表单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { FormFailure } from "@/i18n/errors";
import { Button } from "./ui/button";

const inputClass = "h-11 w-full min-w-0 border border-border bg-background px-3 text-sm focus:border-primary focus:outline-none";
function useReady() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}
async function csrf() {
  const response = await fetch("/api/auth/csrf", { cache: "no-store" });
  const value = await response.json() as { data?: { token?: string } };
  if (!response.ok || !value.data?.token) throw new Error("csrf");
  return value.data.token;
}

export function VerifyEmailForm({ initialToken = "" }: { initialToken?: string }) {
  const ready = useReady(); const t = useTranslations("auth"); const [token, setToken] = useState(initialToken); const [error, setError] = useState(""); const [done, setDone] = useState(false); const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent) { event.preventDefault(); if (!ready || pending) return; setError(""); setPending(true); try { const proof = await csrf(); const response = await fetch("/api/auth/email-verification", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": proof }, body: JSON.stringify({ token }) }); if (!response.ok) throw new FormFailure(t("actionFailure")); setDone(true); } catch (cause) { setError(cause instanceof FormFailure ? cause.message : t("actionFailure")); } finally { setPending(false); } }
  if (done) return <div className="space-y-4"><p role="status" className="text-sm text-primary">{t("verificationSuccess")}</p><Link href="/" className="terminal-link">{t("backHome")}</Link></div>;
  return <form onSubmit={submit} className="space-y-4"><label htmlFor="email-token" className="section-label text-muted-foreground">{t("verificationToken")}</label><input id="email-token" className={inputClass} disabled={!ready || pending} value={token} onChange={event => setToken(event.target.value)} required autoCapitalize="none" spellCheck={false} /><p className="text-xs leading-5 text-muted-foreground">{t("verificationHelp")}</p>
    <Link href="/register" className="terminal-link block text-sm">{t("resendRegistration")}</Link>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}<Button type="submit" disabled={!ready || pending} className="h-11 w-full">{pending ? t("wait") : t("verifyEmail")}</Button></form>;
}

export function ForgotPasswordForm() {
  const ready = useReady(); const t = useTranslations("auth"); const [email, setEmail] = useState(""); const [done, setDone] = useState(false); const [error, setError] = useState(""); const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent) { event.preventDefault(); if (!ready || pending) return; setPending(true); setError(""); try { const proof = await csrf(); const response = await fetch("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": proof }, body: JSON.stringify({ email }) }); if (!response.ok) throw new FormFailure(t("actionFailure")); setDone(true); } catch (cause) { setError(cause instanceof FormFailure ? cause.message : t("actionFailure")); } finally { setPending(false); } }
  return <form onSubmit={submit} className="space-y-4">{done ? <><p role="status" className="text-sm text-primary">{t("resetRequestSent")}</p><Link href="/reset-password" className="terminal-link">{t("resetTitle")}</Link></> : <><label htmlFor="forgot-email" className="section-label text-muted-foreground">{t("email")}</label><input id="forgot-email" type="email" className={inputClass} disabled={!ready || pending} value={email} onChange={event => setEmail(event.target.value)} required autoComplete="email" />{error && <p role="alert" className="text-sm text-destructive">{error}</p>}<Button type="submit" disabled={!ready || pending} className="h-11 w-full">{pending ? t("wait") : t("sendReset")}</Button></>}</form>;
}

export function ResetPasswordForm({ initialToken = "" }: { initialToken?: string }) {
  const ready = useReady(); const t = useTranslations("auth"); const [token, setToken] = useState(initialToken); const [password, setPassword] = useState(""); const [confirmation, setConfirmation] = useState(""); const [done, setDone] = useState(false); const [error, setError] = useState(""); const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent) { event.preventDefault(); if (password !== confirmation) { setError(t("mismatch")); return; } if (new TextEncoder().encode(password).length < 8) { setError(t("passwordSize")); return; } setPending(true); setError(""); try { const proof = await csrf(); const response = await fetch("/api/auth/reset-password", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": proof }, body: JSON.stringify({ token, password }) }); if (!response.ok) throw new FormFailure(t("actionFailure")); setDone(true); } catch (cause) { setError(cause instanceof FormFailure ? cause.message : t("actionFailure")); } finally { setPending(false); } }
  if (done) return <div className="space-y-4"><p role="status" className="text-sm text-primary">{t("resetSuccess")}</p><Link href="/login" className="terminal-link">{t("signInLink")}</Link></div>;
  return <form onSubmit={submit} className="space-y-4"><label htmlFor="reset-token" className="section-label text-muted-foreground">{t("resetToken")}</label><input id="reset-token" className={inputClass} disabled={!ready || pending} value={token} onChange={event => setToken(event.target.value)} required autoCapitalize="none" spellCheck={false} /><label htmlFor="reset-password" className="section-label text-muted-foreground">{t("newPassword")}</label><input id="reset-password" type="password" className={inputClass} disabled={!ready || pending} value={password} onChange={event => setPassword(event.target.value)} required autoComplete="new-password" /><label htmlFor="reset-confirmation" className="section-label text-muted-foreground">{t("confirmPassword")}</label><input id="reset-confirmation" type="password" className={inputClass} disabled={!ready || pending} value={confirmation} onChange={event => setConfirmation(event.target.value)} required autoComplete="new-password" />{error && <p role="alert" className="text-sm text-destructive">{error}</p>}<Button type="submit" disabled={!ready || pending} className="h-11 w-full">{pending ? t("wait") : t("resetPassword")}</Button></form>;
}
