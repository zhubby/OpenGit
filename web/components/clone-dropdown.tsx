/**
 * [INPUT]: 仓库的两个公开克隆地址、当前分支和可选归档链接。
 * [OUTPUT]: 可用键盘与触屏操作的克隆下拉面板，支持复制、失败时手动选择和归档下载。
 * [POS]: 仓库代码目录与文件共用的客户端操作入口。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Code2, Copy, Download, Globe, KeyRound } from "lucide-react";
import { useTranslations } from "next-intl";
import type { CloneUrls } from "@/lib/opengit/clone-urls";
import { buttonVariants } from "@/components/ui/button";

type CopyFeedback = { url: string; status: "copied" | "manual" };

function CloneAddresses({ urls }: { urls: CloneUrls }) {
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null);
  const attempt = useRef(0);

  useEffect(() => {
    if (feedback?.status !== "copied") return;
    const timer = window.setTimeout(() => setFeedback(null), 2200);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy(field: HTMLTextAreaElement) {
    const current = ++attempt.current;
    const url = field.value;
    setFeedback(null);
    try {
      await navigator.clipboard.writeText(url);
      if (current === attempt.current) setFeedback({ url, status: "copied" });
    } catch {
      if (current !== attempt.current || !field.isConnected) return;
      field.focus();
      field.select();
      setFeedback({ url, status: "manual" });
    }
  }

  return (
    <div className="space-y-4 p-4">
      <CloneAddress protocol={urls.http?.startsWith("http:") ? "HTTP" : "HTTPS"} url={urls.http} feedback={feedback} copy={copy} />
      <CloneAddress protocol="SSH" url={urls.ssh} feedback={feedback} copy={copy} />
    </div>
  );
}

function CloneAddress({ protocol, url, feedback, copy }: {
  protocol: string;
  url: string | null;
  feedback: CopyFeedback | null;
  copy: (field: HTMLTextAreaElement) => void;
}) {
  const t = useTranslations("repository");
  const field = useRef<HTMLTextAreaElement>(null);
  const status = feedback?.url === url ? feedback.status : null;
  const Icon = protocol === "SSH" ? KeyRound : Globe;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
        <span className="flex items-center gap-2 font-semibold"><Icon size={14} aria-hidden className="text-primary" />{protocol}</span>
        <span role="status" className={status === "manual" ? "text-[var(--amber)]" : "text-primary"}>
          {status === "copied" ? t("address_copied") : status === "manual" ? t("copy_manually") : null}
        </span>
      </div>
      {url ? (
        <div className="flex border border-border bg-background focus-within:border-primary">
          <textarea ref={field} rows={2} readOnly spellCheck={false} aria-label={t("clone_url", { protocol })} value={url}
            onClick={event => event.currentTarget.select()}
            className="field-sizing-content max-h-28 min-w-0 flex-1 resize-none break-all px-2.5 py-3 font-mono text-xs leading-4 text-foreground focus:outline-none" />
          <button type="button" onClick={() => field.current && copy(field.current)} aria-label={t("copy_clone_url", { protocol })}
            title={t("copy_clone_url", { protocol })}
            className="flex min-h-10 w-10 shrink-0 items-center justify-center border-l border-border bg-card hover:bg-muted hover:text-primary">
            {status === "copied" ? <Check size={16} className="text-primary" aria-hidden /> : <Copy size={16} aria-hidden />}
          </button>
        </div>
      ) : <p className="text-xs text-muted-foreground">{t("clone_url_unavailable")}</p>}
    </div>
  );
}

export function CloneDropdown({ urls, revision, archiveHref }: {
  urls: CloneUrls;
  revision: string;
  archiveHref?: string;
}) {
  const t = useTranslations("repository");
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector("section")?.scrollIntoView({ block: "nearest" });
    function dismissOutside(event: Event) {
      if (!(event.target instanceof Node) || root.current?.contains(event.target)) return;
      // WebKit 从地址框点击按钮时会先把焦点交给外层 main，此时点击还未触发。
      if (event.type === "focusin" && event.target.contains(root.current)) return;
      setOpen(false);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);

  return (
    <div ref={root} className="relative shrink-0">
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={open ? id : undefined}
        className={buttonVariants({ size: "sm" })} onClick={() => setOpen(value => !value)}
        onKeyDown={event => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => root.current?.querySelector("textarea")?.focus());
        }}>
        <Code2 aria-hidden /> {t("clone")} <ChevronDown aria-hidden className={open ? "rotate-180" : ""} />
      </button>
      {open && (
        <section id={id} aria-label={t("clone_repository")}
          className="panel absolute right-0 top-full z-30 mt-1 max-h-[calc(100dvh-4rem)] w-[26rem] max-w-[calc(100vw-2rem)] scroll-mb-3 overflow-y-auto shadow-2xl">
          <CloneAddresses urls={urls} />
          <div className="border-t border-border p-1 text-xs">
            {archiveHref ? (
              <a href={archiveHref} download onClick={() => setOpen(false)}
                className="flex min-h-10 items-center gap-2 px-3 hover:bg-muted hover:text-primary">
                <Download size={16} aria-hidden />
                <span className="shrink-0">{t("archive")}</span>
                <span className="ml-auto truncate font-mono text-muted-foreground" title={revision}>{revision}.tar</span>
              </a>
            ) : (
              <button type="button" disabled title={t("archive_downloads_are_unavailable_in_this_demo")}
                className="flex min-h-10 w-full items-center gap-2 px-3 text-muted-foreground">
                <Download size={16} aria-hidden /> {t("archive")}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
