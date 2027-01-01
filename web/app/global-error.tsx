/**
 * [INPUT]: 根布局失效时的恢复回调、浏览器语言和随应用打包的通用文案。
 * [OUTPUT]: 无翻译上下文的中英文恢复文档，语言不可用时保留英语兜底。
 * [POS]: 根级异常兜底，不再次请求故障的账号偏好或词典。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@/i18n/config";
import { resolveBrowserLocale } from "@/i18n/resolve";
import en from "@/messages/en/common.json";
import zh from "@/messages/zh-CN/common.json";

export default function GlobalError({ reset }: { reset: () => void }) {
  const [locale, setLocale] = useState<Locale>("en");
  useEffect(() => {
    setLocale(resolveBrowserLocale(navigator.languages?.join(",") || navigator.language));
  }, []);
  const messages = locale === "zh-CN" ? zh : en;
  return <html lang={locale}><body style={{ fontFamily: "system-ui, sans-serif", padding: "3rem", lineHeight: 1.6 }}>
    <h1 role="alert">{messages.viewFailure}</h1>
    <button onClick={reset} style={{ minHeight: 44, padding: "0.5rem 1rem" }}>{messages.retry}</button>
  </body></html>;
}
