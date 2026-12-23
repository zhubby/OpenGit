/**
 * [INPUT]: 本人当前语言偏好或明确标识的演示偏好。
 * [OUTPUT]: 设置概览中的语言选择、保存范围、失败草稿和保留完整地址的语言刷新。
 * [POS]: 个人设置语言表单，真实保存由后端本人接口授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";

const savedLanguageKey = "opengit.language.saved";

export function LanguageForm({ initial, demo = false }: { initial: LanguagePreference; demo?: boolean }) {
  const t = useTranslations("account");
  const [language, setLanguage] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
    // 只在重载后显示一次回执，界面语言仍由服务端按当前账号解析。
    try {
      const previous = sessionStorage.getItem(savedLanguageKey);
      sessionStorage.removeItem(savedLanguageKey);
      if (previous === initial) setSaved(true);
    } catch { /* 禁用存储时仍可切换语言。 */ }
  }, [initial]);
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
      // 切换语言时同时更新文档、服务端标题和客户端词典，保留查询参数和锚点。
      try { sessionStorage.setItem(savedLanguageKey, language); } catch { /* 回执可选。 */ }
      window.location.reload();
    } catch {
      setError(true);
      setPending(false);
    }
  }
  return <form onSubmit={submit} aria-label={t("preferences")}>
    <div className="grid items-center gap-4 p-4 sm:p-5 lg:grid-cols-[1fr_15rem] lg:gap-8">
      <div>
        <label htmlFor="account-language" className="text-sm font-semibold">{t("language")}</label>
        <p id="language-help" className="mt-1 text-[13px] leading-5 text-muted-foreground">{t("help")}</p>
      </div>
      <div className="relative">
        <select id="account-language" aria-describedby="language-help" disabled={!ready || pending}
          className="h-11 w-full cursor-pointer appearance-none border border-border bg-background pl-3 pr-10 text-sm hover:border-primary disabled:cursor-wait"
          value={language} onChange={event => {
            if (isLanguagePreference(event.target.value)) {
              setLanguage(event.target.value); setSaved(false); setError(false);
            }
          }}>
          <option value="auto">{t("auto")}</option><option value="zh-CN">简体中文</option><option value="en">English</option>
        </select>
        <ChevronDown size={16} aria-hidden className="pointer-events-none absolute right-3 top-3.5 text-primary" />
      </div>
    </div>
    <div className="flex flex-col items-stretch justify-between gap-4 border-t border-border px-4 py-4 sm:flex-row sm:items-center sm:px-5">
      <div className="min-w-0 text-xs leading-5">
        {error ? <p role="alert" className="text-destructive">{t("saveFailure")}</p>
          : saved ? <p role="status" className="flex items-center gap-2 text-primary"><Check size={16} aria-hidden />{t("saved")}</p>
          : <p className={demo ? "text-[var(--amber)]" : "text-muted-foreground"}>{t(demo ? "demo" : "sync")}</p>}
      </div>
      <Button disabled={!ready || pending} type="submit" className="h-11"><Save aria-hidden />{t(pending ? "saving" : "save")}</Button>
    </div>
  </form>;
}
