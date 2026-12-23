/**
 * [INPUT]: 完整提交 SHA 和浏览器剪贴板权限。
 * [OUTPUT]: 一键复制和短时成功反馈，无法访问剪贴板时选中完整 SHA 供手动复制。
 * [POS]: 提交历史与单次提交详情共用的客户端操作。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";

export function CopySha({ oid }: { oid: string }) {
  const t = useTranslations("history");
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(oid);
      setCopied(true);
    } catch {
      setCopied(false);
      dialog.current?.showModal();
      field.current?.focus();
      field.current?.select();
    }
  }

  return <>
    <button type="button" onClick={copy} aria-label={t("copy_sha")} title={t("copy_sha")}
      className="inline-flex size-9 shrink-0 items-center justify-center text-muted-foreground hover:bg-muted hover:text-primary">
      {copied ? <Check size={15} aria-hidden className="text-primary" /> : <Copy size={15} aria-hidden />}
    </button>
    {copied && <span role="status" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 mx-auto w-fit border border-primary bg-card px-3 py-2 text-xs text-primary">
      {t("copied")}
    </span>}
    <dialog ref={dialog} aria-label={t("copy_sha")} className="m-auto w-[26rem] max-w-[calc(100%-2rem)] border border-border bg-card p-4 text-foreground backdrop:bg-black/60">
      <p className="mb-3 text-sm">{t("manual_copy")}</p>
      <input ref={field} readOnly aria-label={t("full_sha")} value={oid} onClick={event => event.currentTarget.select()}
        className="w-full border border-border bg-background px-2 py-3 font-mono text-xs" />
      <form method="dialog" className="mt-3 text-right">
        <button className="border border-border px-4 py-2 text-xs hover:text-primary">{t("close")}</button>
      </form>
    </dialog>
  </>;
}
