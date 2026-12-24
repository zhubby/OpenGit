/**
 * [INPUT]: 本人当前语言偏好或明确标识的演示偏好。
 * [OUTPUT]: 选择后立即保存，失败时提供原选择重试，成功时保留完整地址刷新。
 * [POS]: 界面设置的客户端语言选择，真实写入由本人接口授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown } from "lucide-react";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";
import { browserWrite } from "@/lib/api/browser-write";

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

  async function save(next: LanguagePreference) {
    if (pending) return;
    setLanguage(next); setPending(true); setError(false); setSaved(false);
    try {
      if (demo) {
        document.cookie = `opengit_demo_language=${next}; Path=/; SameSite=Lax; Max-Age=31536000${location.protocol === "https:" ? "; Secure" : ""}`;
      } else {
        const result = await browserWrite<{ language: string }>("/api/account/preferences", "PATCH", { language: next });
        if (result.language !== next) throw new Error();
      }
      // 同时更新文档、服务端标题和客户端词典，保留查询参数和锚点。
      try { sessionStorage.setItem(savedLanguageKey, next); } catch { /* 回执可选。 */ }
      window.location.reload();
    } catch {
      setError(true);
      setPending(false);
    }
  }

  return <div className="grid items-start gap-4 p-4 sm:p-5 lg:grid-cols-[1fr_15rem] lg:gap-8">
    <div>
      <label htmlFor="account-language" className="sr-only">{t("language")}</label>
      <p id="language-help" className="text-sm leading-6">{t("help")}</p>
      <p className={`mt-1 text-xs leading-5 ${demo ? "text-[var(--amber)]" : "text-muted-foreground"}`}>{t(demo ? "demo" : "sync")}</p>
    </div>
    <div>
      <div className="relative">
        <select id="account-language" aria-describedby="language-help" disabled={!ready || pending}
          className="h-11 w-full cursor-pointer appearance-none border border-border bg-background pl-3 pr-10 text-sm hover:border-primary disabled:cursor-wait"
          value={language} onChange={event => {
            const next = event.currentTarget.value;
            if (isLanguagePreference(next)) void save(next);
          }}>
          <option value="auto">{t("auto")}</option><option value="zh-CN">简体中文</option><option value="en">English</option>
        </select>
        <ChevronDown size={16} aria-hidden className="pointer-events-none absolute right-3 top-3.5 text-primary" />
      </div>
      {error ? <div className="mt-2 text-xs leading-5">
        <p role="alert" className="text-destructive">{t("saveFailure")}</p>
        <button type="button" className="terminal-link min-h-10" onClick={() => save(language)}>{t("retry")}</button>
      </div> : (pending || saved) && <p role="status" className="mt-2 flex items-center gap-2 text-xs text-primary">
        {saved && <Check size={16} aria-hidden />}{t(pending ? "saving" : "saved")}
      </p>}
    </div>
  </div>;
}
