/**
 * [INPUT]: 账号密码、注册确认或当前密码和改密确认。
 * [OUTPUT]: 仅水合后启用的 CSRF 认证请求、脱敏错误及提交后清空密码。
 * [POS]: 登录、注册和账户安全页面的客户端表单。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import { Button } from "./ui/button";

type Mode = "login" | "register" | "password";
const inputClass = "h-11 w-full min-w-0 border border-border bg-background px-3 text-sm focus:border-primary focus:outline-none";

export function PasswordForm({ mode }: { mode: Mode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [login, setLogin] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [pending, setPending] = useState(false);
  const creating = mode !== "login";
  const changing = mode === "password";
  const title = changing ? "Change password" : mode === "register" ? "Create account" : "Sign in";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(""); setSuccess(false);
    const bytes = new TextEncoder().encode(password).length;
    if (bytes < (creating ? 8 : 1) || bytes > 256) { setError("New passwords require 8 to 256 UTF-8 bytes. Login passwords must contain at most 256 bytes."); return; }
    if (creating && password !== confirmation) { setError("Passwords do not match."); return; }
    setPending(true);
    try {
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const proof = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !proof.data?.token) throw new Error("Unable to start a secure request.");
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST", headers: { "content-type": "application/json", "x-csrf-token": proof.data.token },
        body: JSON.stringify(changing ? { currentPassword, password } : { login, password }),
      });
      if (!response.ok) {
        const body = await response.json() as { error?: { message?: string } };
        const message = response.status === 401 ? "The credentials were rejected." : response.status === 409 ? "That username is already in use." : response.status === 429 ? "Too many attempts. Try again in one minute." : body.error?.message;
        throw new Error(message || "Unable to complete the request.");
      }
      if (changing) setSuccess(true);
      else window.location.assign("/");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to complete the request."); }
    finally { setPassword(""); setCurrentPassword(""); setConfirmation(""); setPending(false); }
  }

  return <form aria-label={title} method="post" action={`/api/auth/${mode}`} className="space-y-4" onSubmit={submit}>
    {!changing && <div className="space-y-2"><label htmlFor={`${mode}-login`} className="section-label text-muted-foreground">Username</label>
      <input disabled={!ready} className={inputClass} id={`${mode}-login`} autoComplete="username" required maxLength={80} value={login} onChange={event => setLogin(event.target.value)} autoCapitalize="none" spellCheck={false} />
    </div>}
    {changing && <div className="space-y-2"><label htmlFor="current-password" className="section-label text-muted-foreground">Current password</label>
      <input disabled={!ready} className={inputClass} id="current-password" autoComplete="current-password" type="password" required maxLength={256} value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} />
    </div>}
    <div className="space-y-2"><label htmlFor={`${mode}-password`} className="section-label text-muted-foreground">{creating ? "New password" : "Password"}</label>
      <input disabled={!ready} className={inputClass} id={`${mode}-password`} autoComplete={creating ? "new-password" : "current-password"} type="password" required maxLength={256} value={password} onChange={event => setPassword(event.target.value)} />
    </div>
    {creating && <div className="space-y-2"><label htmlFor={`${mode}-confirmation`} className="section-label text-muted-foreground">Confirm password</label>
      <input disabled={!ready} className={inputClass} id={`${mode}-confirmation`} autoComplete="new-password" type="password" required maxLength={256} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
    </div>}
    {creating && <p className="text-xs leading-5 text-muted-foreground">Use a unique password of 8 to 256 UTF-8 bytes.{changing ? " Other sessions and personal tokens will be revoked. This session stays signed in." : " Registration creates a regular user account."}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {success && <p role="status" className="text-sm text-primary">Password changed. Other sessions and personal tokens have been revoked.</p>}
    <Button type="submit" disabled={!ready || pending} className="h-11 w-full text-sm">{pending ? "Please wait…" : title}</Button>
  </form>;
}
