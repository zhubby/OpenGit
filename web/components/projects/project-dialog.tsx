/**
 * [INPUT]: 项目创建或看板新增操作、表单字段、提交回调和本地化错误。
 * [OUTPUT]: 共享模态表单、焦点恢复、等待和失败时的草稿保留。
 * [POS]: 项目目录和看板的写入入口，重试遵守服务端等待时间。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { asFailure, type WriteFailure } from "@/lib/api/browser-write";

export function ProjectDialog({ title, action, error, onClose, onSubmit, children }: {
  title: string; action: string; error: string; onClose: () => void;
  onSubmit: (form: FormData) => Promise<string | void>; children: ReactNode;
}) {
  const t = useTranslations("directory");
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [invalid, setInvalid] = useState("");
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState(false);
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const blocked = pending || waiting || failure?.uncertain;

  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLInputElement>("input:not([readonly])")?.focus();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked) return;
    setInvalid("");
    setFailure(undefined);
    setPending(true);
    try {
      const message = await onSubmit(new FormData(event.currentTarget));
      if (message) setInvalid(message);
      else close();
    } catch (cause) {
      setFailure(asFailure(cause, true));
    } finally { setPending(false); }
  }

  return <dialog ref={dialog} aria-labelledby={id} onCancel={event => { event.preventDefault(); if (!pending) close(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,calc(100%-2rem))] overflow-y-auto text-foreground backdrop:bg-black/70">
    <header className="panel-heading">
      <h2 id={id} className="font-pixel text-lg font-semibold">{title}</h2>
      <Button size="icon" variant="ghost" aria-label={t("close")} onClick={close} disabled={pending}><X aria-hidden /></Button>
    </header>
    <form aria-label={title} onSubmit={submit} className="grid min-w-0 gap-4 p-4 text-sm sm:p-5">
      <fieldset disabled={pending} className="grid min-w-0 gap-4 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-2">{children}</fieldset>
      {invalid && <p role="alert" className="text-sm text-destructive">{invalid}</p>}
      {failure && <RequestFailure failure={failure} message={error} />}
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        <Button variant="outline" disabled={pending} onClick={close}>{t("cancel")}</Button>
        <Button type="submit" disabled={blocked}>{pending ? t("saving") : action}</Button>
      </footer>
    </form>
  </dialog>;
}
