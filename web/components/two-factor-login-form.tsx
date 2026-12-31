/**
 * [INPUT]: 密码登录产生的短期二次挑战、保持登录选择和用户输入的 TOTP/恢复码。
 * [OUTPUT]: 完成二次认证并进入 OpenGit 会话。
 * [POS]: 登录页第二步交互。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { FormFailure } from "@/i18n/errors";
import { Button } from "./ui/button";
const field = "h-11 w-full min-w-0 border border-border bg-background px-3 text-sm focus:border-primary focus:outline-none";
export const TWO_FACTOR_CHALLENGE_STORAGE_KEY = "opengit:two-factor-challenge";

export function TwoFactorLoginForm() {
  const t = useTranslations("auth");
  const [challenge, setChallenge] = useState("");
  const [remember, setRemember] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    try {
      const value = JSON.parse(window.sessionStorage.getItem(TWO_FACTOR_CHALLENGE_STORAGE_KEY) ?? "null");
      if (typeof value?.challenge === "string" && value.challenge && typeof value.remember === "boolean") {
        setChallenge(value.challenge);
        setRemember(value.remember);
        return;
      }
    } catch { /* 无法读取挑战时重新登录。 */ }
    window.location.replace("/login");
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    setError("");
    setPending(true);
    try {
      if (!challenge) throw new FormFailure(t("twoFactorFailure"));
      const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
      const proof = await csrf.json() as { data?: { token?: string } };
      if (!csrf.ok || !proof.data?.token) throw new FormFailure(t("secureError"));
      const response = await fetch("/api/auth/two-factor", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": proof.data.token },
        body: JSON.stringify({ challenge, code, remember }),
      });
      if (!response.ok) throw new FormFailure(t("twoFactorFailure"));
      window.sessionStorage.removeItem(TWO_FACTOR_CHALLENGE_STORAGE_KEY);
      window.location.assign("/");
    } catch (cause) {
      setError(cause instanceof FormFailure ? cause.message : t("twoFactorFailure"));
    } finally {
      setCode("");
      setPending(false);
    }
  }

  return <form onSubmit={submit} className="space-y-4">
    <label htmlFor="two-factor-code" className="section-label text-muted-foreground">{t("twoFactorCode")}</label>
    <input id="two-factor-code" className={field} value={code} onChange={event => setCode(event.target.value)}
      required autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={19}
      disabled={!challenge || pending} autoFocus />
    <p className="text-xs leading-5 text-muted-foreground">{t("twoFactorHelp")}</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" disabled={!challenge || pending} className="h-11 w-full">{pending ? t("wait") : t("twoFactorContinue")}</Button>
  </form>;
}
