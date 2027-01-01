/**
 * [INPUT]: 服务端按仓库权限提供的常规、访问权限、安全、Webhooks 面板与当前 URL。
 * [OUTPUT]: 响应式设置标签与淡入面板，切换时保留表单草稿与浏览历史。
 * [POS]: 仓库设置页的客户端导航，权限由页面和各写入接口独立校验。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { ChevronRight, KeyRound, ShieldCheck, SlidersHorizontal, Webhook } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import styles from "./react-bits/animated-content.module.css";

type SettingsPanels = { general?: ReactNode; access?: ReactNode; security?: ReactNode; webhooks?: ReactNode };

export function RepositorySettingsTabs({ general, access, security, webhooks }: SettingsPanels) {
  const t = useTranslations("repository");
  const hooks = useTranslations("webhooks");
  const id = useId();
  const params = useSearchParams();
  const tabs = [
    ...(general ? [{ key: "general", label: t("settings_general"), Icon: SlidersHorizontal, content: general }] : []),
    ...(access ? [{ key: "access", label: t("access"), Icon: ShieldCheck, content: access }] : []),
    ...(security ? [{ key: "security", label: t("settings_security"), Icon: KeyRound, content: security }] : []),
    ...(webhooks ? [{ key: "webhooks", label: hooks("title"), Icon: Webhook, content: webhooks }] : []),
  ];
  const active = tabs.find(tab => tab.key === params.get("tab")) ?? tabs[0];
  const [vertical, setVertical] = useState(true);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 48rem)");
    const update = () => setVertical(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function select(key: string) {
    if (key === active.key) return;
    const url = new URL(window.location.href);
    if (key === "general") url.searchParams.delete("tab");
    else url.searchParams.set("tab", key);
    window.history.pushState(null, "", url);
  }

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowDown": case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "ArrowUp": case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    document.getElementById(`${id}-${tabs[next].key}`)?.focus();
    select(tabs[next].key);
  }

  return <div className="grid items-start gap-4 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
    <aside className="panel md:sticky md:top-6">
      <div className="panel-heading min-h-16">
        <h1 id={id} className="text-base font-semibold">{t("settings")}</h1>
      </div>
      <div role="tablist" aria-labelledby={id} aria-orientation={vertical ? "vertical" : "horizontal"}
        className="flex flex-wrap gap-1 p-1.5 md:flex-col md:p-2">
        {tabs.map(({ key, label, Icon }, index) => (
          <button key={key} id={`${id}-${key}`} type="button" role="tab"
            aria-controls={`${id}-${key}-panel`} aria-selected={key === active.key} tabIndex={key === active.key ? 0 : -1}
            onClick={() => select(key)} onKeyDown={event => move(event, index)}
            className="flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap border-b-2 border-transparent px-1 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-selected:border-primary aria-selected:bg-muted aria-selected:text-primary sm:px-2 sm:text-sm md:justify-start md:gap-3 md:border-b-0 md:border-l-2 md:px-3">
            <Icon size={16} className="hidden shrink-0 sm:block" aria-hidden />
            {label}
            {key === active.key && <ChevronRight size={15} className="ml-auto hidden md:block" aria-hidden />}
          </button>
        ))}
      </div>
    </aside>
    {tabs.map(({ key, content }) => (
      <div key={key} id={`${id}-${key}-panel`} role="tabpanel" aria-labelledby={`${id}-${key}`}
        hidden={key !== active.key} className={`${styles.panel} min-w-0`}>
        {content}
      </div>
    ))}
  </div>;
}
