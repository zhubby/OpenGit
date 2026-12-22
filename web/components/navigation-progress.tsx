/**
 * [INPUT]: App Router 过渡、浏览器整页导航与当前语言。
 * [OUTPUT]: 延迟显示、完成后淡出的全站顶部加载光带。
 * [POS]: 根布局的独立反馈层，保留原有链接、下载和权限检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { useEffect, useOptimistic, useState } from "react";
import { isPageNavigation, navigationStart } from "@/instrumentation-client";

type DocumentNavigation = Event & {
  destination: { url: string; sameDocument: boolean };
  downloadRequest: string | null;
  signal: AbortSignal;
};

export function NavigationProgress() {
  const t = useTranslations("common");
  const [routing, markRouting] = useOptimistic(false);
  const [leaving, setLeaving] = useState(false);
  const [phase, setPhase] = useState<"idle" | "loading" | "complete">("idle");
  const pending = routing || leaving;

  useEffect(() => {
    // 同步加入 Next.js 的过渡，路由提交、被替代或取消时由 React 收回。
    function startRoute() {
      setLeaving(false);
      markRouting(true);
    }

    // 管理入口和登录跳转会整页加载，不经过 App Router。
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    function reset() { setLeaving(false); }
    function navigate(event: Event) {
      const { destination, downloadRequest, signal } = event as DocumentNavigation;
      if (destination.sameDocument || downloadRequest != null || !isPageNavigation(new URL(destination.url))) return;
      setLeaving(true);
      signal.addEventListener("abort", reset, { once: true });
    }
    function followLink(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element && event.target.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      if (isPageNavigation(new URL(link.href))) setLeaving(true);
    }

    window.addEventListener(navigationStart, startRoute);
    window.addEventListener("pageshow", reset);
    if (navigation) navigation.addEventListener("navigate", navigate);
    else window.addEventListener("click", followLink);
    return () => {
      window.removeEventListener(navigationStart, startRoute);
      window.removeEventListener("pageshow", reset);
      navigation?.removeEventListener("navigate", navigate);
      window.removeEventListener("click", followLink);
    };
  }, [markRouting]);

  useEffect(() => {
    if (!leaving) return;
    // 浏览器取消整页跳转时，旧版浏览器没有对应的取消事件。
    const timeout = window.setTimeout(() => setLeaving(false), 30_000);
    return () => window.clearTimeout(timeout);
  }, [leaving]);

  useEffect(() => {
    if (!pending) {
      setPhase(current => current === "loading" ? "complete" : current);
      return;
    }
    // 新导航可能在上一次淡出期间开始，先归位，避免光条倒退。
    setPhase("idle");
    const timer = window.setTimeout(() => setPhase("loading"), 90);
    return () => window.clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (phase !== "complete") return;
    const timer = window.setTimeout(() => setPhase("idle"), 320);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return <div className="navigation-progress" data-phase={phase} role="progressbar"
    aria-label={t("loading")} aria-hidden={phase !== "loading"} />;
}
