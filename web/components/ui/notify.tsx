/**
 * [INPUT]: 客户端操作完成后的本地化短消息及其类型。
 * [OUTPUT]: 页面顶部居中的单条通知，可手动关闭，重复触发重新计时。
 * [POS]: 根布局共享的即时反馈，不写入站内收件箱，不替代表单错误。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";
import styles from "./notify.module.css";

const icons = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert };
type Kind = keyof typeof icons;
type Notice = { kind: Kind; message: string; dialog: HTMLDialogElement | null };

// 刷新语言后，表单可能先于根布局订阅完成。保留最新一条直至实际展示。
let current: Notice | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(notice: Notice | null) {
  current = notice;
  listeners.forEach(listener => listener());
}
function show(kind: Kind, message: string) {
  if (typeof document === "undefined" || !message.trim()) return;
  // 原生模态框位于浏览器顶层，外部节点会被遮挡且不能交互。
  const dialog = document.activeElement?.closest<HTMLDialogElement>("dialog[open]")
    ?? document.querySelector<HTMLDialogElement>("dialog[open]");
  publish({ kind, message, dialog });
}

export const notify = {
  success: (message: string) => show("success", message),
  info: (message: string) => show("info", message),
  warning: (message: string) => show("warning", message),
  error: (message: string) => show("error", message),
  dismiss: () => publish(null),
};

export function NotifyHost() {
  const notice = useSyncExternalStore(subscribe, () => current, () => null);
  const t = useTranslations("common");
  useEffect(() => {
    if (!notice) return;
    const dismiss = () => { if (current === notice) notify.dismiss(); };
    const timer = window.setTimeout(dismiss, 3000);
    notice.dialog?.addEventListener("close", dismiss);
    return () => {
      window.clearTimeout(timer);
      notice.dialog?.removeEventListener("close", dismiss);
    };
  }, [notice]);

  if (!notice) return null;
  const { kind, message, dialog } = notice;
  const Icon = icons[kind];
  const content = <div className={styles.notice} data-notify={kind}>
    <Icon size={18} aria-hidden />
    <span role={kind === "error" ? "alert" : "status"} aria-atomic="true">{message}</span>
    <button type="button" onClick={notify.dismiss} aria-label={t("dismissNotice")}>
      <X size={15} aria-hidden />
    </button>
  </div>;
  return dialog ? createPortal(content, dialog) : content;
}
