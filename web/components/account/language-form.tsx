/**
 * [INPUT]: 本人当前语言偏好或明确标识的演示偏好。
 * [OUTPUT]: 保留失败草稿的安全保存和当前路径语言刷新。
 * [POS]: 个人设置语言表单，真实保存由后端本人接口授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useState, useEffect } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";
export function LanguageForm({ initial, demo = false }: { initial: LanguagePreference; demo?: boolean }) {
  const t = useTranslations("account");
  const locale = useLocale();
  const router = useRouter();
  const [language, setLanguage] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true); setError(false); setSaved(false);
    try {
      if (demo) {
        document.cookie = `opengit_demo_language=${language}; Path=/; SameSite=Lax; Max-Age=31536000${location.protocol === "https:" ? "; Secure" : ""}`;
      } else {
        const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
        const proof = await csrf.json() as { data?: { token?: string } };
        if (!csrf.ok || !proof.data?.token) throw new Error();
        const response = await fetch("/api/account/preferences", {
          method: "PATCH", headers: { "content-type": "application/json", "x-csrf-token": proof.data.token }, body: JSON.stringify({ language }),
        });
        if (!response.ok) throw new Error();
        const body = await response.json() as { data?: { language?: unknown } };
        if (body.data?.language !== language) throw new Error();
      }
      setSaved(true); router.refresh();
    } catch { setError(true); }
    finally { setPending(false); }
  }
  return <form onSubmit={submit} className="space-y-4" aria-label={t("preferences")}>
    <p className="text-sm leading-6 text-muted-foreground">{t("help")}</p>
    {demo && <p className="text-xs leading-5 text-[var(--amber)]">{t("demo")}</p>}
    <label htmlFor="account-language" className="section-label">{t("language")}</label>
    <select id="account-language" disabled={!ready || pending} className="panel h-11 w-full px-3 text-sm" value={language}
      onChange={event => { if (isLanguagePreference(event.target.value)) { setLanguage(event.target.value); setSaved(false); } }}>
      <option value="auto">{t("auto")}</option><option value="zh-CN">简体中文</option><option value="en">English</option>
    </select>
    <p className="text-xs text-muted-foreground">{t("resolved", { language: locale === "zh-CN" ? "简体中文" : "English" })}</p>
    {error && <p role="alert" className="text-sm text-destructive">{t("saveFailure")}</p>}
    {saved && <p role="status" className="text-sm text-primary">{t("saved")}</p>}
    <Button disabled={!ready || pending} type="submit" className="h-11">{t(pending ? "saving" : "save")}</Button>
  </form>;
}
