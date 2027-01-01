/**
 * [INPUT]: 当前运维操作、目标任务与只读演示标志。
 * [OUTPUT]: 独立的操作草稿、影响范围与回收风险确认、一次性新令牌和本地化结果。
 * [POS]: 运维页唯一写入入口。关闭时销毁草稿和轮换回执，结果未知时禁止重复提交。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import type { OperationTask, Report } from "@/lib/admin/operations";
import { asFailure, browserWrite } from "@/lib/api/browser-write";
import { pathPart } from "@/lib/resource-routes";
import { adminCount, adminEventTime } from "./format";

export type Operation = { kind: "index" | "backup" | "maintenance" | "token" }
  | { kind: "cancelTask" | "retryTask"; task: OperationTask };
type Prepared = { token: string; rotation: { previousId: string; id: string; confirmBefore: string; expires: string } };
type Props = { action: Operation; demo: boolean; onClose: () => void; onSaved: () => void };
const input = "mt-1 block min-h-10 w-full min-w-0 border border-border bg-background px-3 text-sm";
const hint = "text-xs leading-5 text-muted-foreground";
const check = "flex items-start gap-2 leading-5 [&_input]:mt-1 [&_input]:shrink-0";
const endpoint = "/api/admin/operations";
const tokenEndpoint = "/api/admin/service-token";

function repository(value: string) {
  if (/^[a-f0-9]{32}$/i.test(value)) return value.toLowerCase();
  const parts = value.split("/");
  return parts.length === 2 && parts.every(part => pathPart(part)) ? value.toLowerCase() : null;
}

export function OperationDialog({ action, demo, onClose, onSaved }: Props) {
  const t = useTranslations("admin.ops");
  const locale = useLocale();
  const { kind } = action;
  const task = "task" in action ? action.task : null;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [review, setReview] = useState(!!task);
  const [all, setAll] = useState(false);
  const [gc, setGc] = useState(false);
  const [value, setValue] = useState("");
  const [ttl, setTtl] = useState("2592000");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [stored, setStored] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const token = kind === "token";
  const dangerous = gc || token || kind === "cancelTask";
  const confirmLabel = t(gc ? "maintenance.gcConfirm" : kind + ".confirm");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>(review ? "[data-safe-focus]" : "input")?.focus();
  }, [review]);

  function close() {
    // 原生 close 事件异步派发。关闭和卸载必须在同一轮完成，避免已隐藏的弹窗保留令牌。
    dialog.current?.close();
    flushSync(onClose);
  }

  function fail(cause: unknown, preparing = false) {
    const failure = asFailure(cause, true);
    const unknown = failure.uncertain && !preparing;
    setUncertain(unknown);
    const key = unknown ? "uncertain" : failure.status === 404 ? "missing"
      : failure.kind === "forbidden" ? "forbidden" : failure.kind === "invalid" ? "invalid"
      : failure.status === 412 && kind === "maintenance" ? "running"
      : failure.status === 412 && kind === "backup" ? "backupUnavailable"
      : failure.status === 412 && token ? "expired"
      : failure.status === 409 && kind === "backup" ? "duplicate"
      : failure.kind === "conflict" ? "conflict" : "failed";
    setError(t("error." + key) + (failure.requestId ? " " + t("request", { id: failure.requestId }) : ""));
  }

  async function next(event: FormEvent) {
    event.preventDefault();
    if (pending || review || uncertain) return;
    setError("");
    const raw = value.trim();
    if (token) {
      if (demo) return;
      if (!/^[a-f0-9]{32}$/i.test(raw)) return setError(t("error.id"));
      if (!/^\d{1,8}$/.test(ttl) || Number(ttl) > 31536000) return setError(t("error.ttl"));
      setPending(true);
      try {
        const result = await browserWrite<Prepared>(tokenEndpoint, "POST", {
          action: "prepare", id: raw.toLowerCase(), ttl: String(Number(ttl)),
        });
        if (!result?.token || result.rotation?.previousId !== raw.toLowerCase()) return setError(t("error.failed"));
        setPrepared(result);
        setReview(true);
      } catch (cause) { fail(cause, true); }
      finally { setPending(false); }
      return;
    }
    const name = kind === "backup" ? pathPart(raw) : all ? "" : repository(raw);
    if (name === null) return setError(t(kind === "backup" ? "error.name" : "error.repo"));
    setValue(name);
    setReview(true);
  }

  async function confirm() {
    if (demo || pending || uncertain || !review || (token && (!prepared || !stored))) return;
    setPending(true);
    setError("");
    try {
      let message: string;
      let warning = false;
      if (prepared) {
        await browserWrite(tokenEndpoint, "POST", { action: "rotate", rotation: prepared.rotation });
        message = t("token.success");
      } else if (task) {
        const cancel = kind === "cancelTask";
        const result = await browserWrite<OperationTask>(endpoint, "POST", {
          action: cancel ? "cancel-task" : "retry-task", id: task.id,
        });
        warning = cancel && result.state !== "cancelled";
        message = warning ? t("taskChanged") : t(kind + ".success");
      } else if (kind === "index") {
        const result = await browserWrite<{ submitted: string }>(endpoint, "POST", { action: "rebuild-index", repo: value, all });
        message = t("index.success", { count: Number(result.submitted) });
      } else if (kind === "backup") {
        await browserWrite(endpoint, "POST", { action: "backup", name: value });
        message = t("backup.success", { name: value });
      } else {
        const result = await browserWrite<Report>(endpoint, "POST", { action: "maintenance", repo: value, gc });
        warning = result.failed !== "0" || result.skipped !== "0";
        message = t("report", {
          completed: adminCount(result.completed, locale), failed: adminCount(result.failed, locale),
          skipped: adminCount(result.skipped, locale),
        });
      }
      close();
      if (warning) notify.warning(message);
      else notify.success(message);
      onSaved();
    } catch (cause) {
      fail(cause);
      setPending(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); if (!pending) close(); }}
    className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,100vw-2rem)] overflow-y-auto overscroll-contain p-0 text-foreground shadow-2xl backdrop:bg-black/70">
    <h2 id={heading} className="border-b border-border px-4 py-3 text-base font-semibold">
      {review ? confirmLabel : t(kind + ".button")}
    </h2>
    <form onSubmit={next} noValidate autoComplete="off">
      <div className="grid min-w-0 grid-cols-1 gap-4 p-4 text-sm leading-6">
        {demo && <p className="text-xs text-[var(--amber)]">{t("preview")}</p>}
        {task ? <>
          <p className="break-all border-l-2 border-primary pl-3 font-mono">{task.id}</p>
          <p>{t(kind + ".impact")}</p>
        </> : prepared ? <>
          <p className="break-all">{t("token.replace", { id: prepared.rotation.previousId })}</p>
          <p>{t("token.store", { time: adminEventTime(prepared.rotation.confirmBefore, locale) })}</p>
          <code className="select-all break-all border border-primary bg-background p-3 text-sm">{prepared.token}</code>
          <label className={check}><input type="checkbox" data-safe-focus checked={stored} disabled={pending || uncertain}
            onChange={event => setStored(event.target.checked)} />{t("token.stored")}</label>
        </> : review ? <>
          <div className="grid gap-1 break-all border-l-2 border-primary pl-3">
            <span className={hint}>{t(kind === "backup" ? "backup.name" : "scope")}</span>
            <strong>{all ? t("all") : value}</strong>
          </div>
          <p className={gc ? "text-destructive" : ""}>{t(gc ? "maintenance.gcImpact" : kind + ".impact")}</p>
        </> : token ? <>
          <label>{t("token.id")}<input className={input} required value={value} disabled={pending}
            autoCapitalize="none" spellCheck={false} onChange={event => setValue(event.target.value)} /></label>
          <label>{t("token.ttl")}<input className={input} required inputMode="numeric" value={ttl}
            disabled={pending} onChange={event => setTtl(event.target.value)} /></label>
          <p className={hint}>{t("token.ttlHelp")}</p>
        </> : kind === "backup" ? <>
          <label>{t("backup.name")}<input className={input} required value={value} autoCapitalize="none"
            onChange={event => setValue(event.target.value)} /></label>
          <p className={hint}>{t("backup.help")}</p>
        </> : <>
          <label>{t("repo")}<input className={input} disabled={all} required={!all} value={value}
            placeholder={t("repoHint")} autoCapitalize="none" spellCheck={false} onChange={event => setValue(event.target.value)} /></label>
          <label className={check}><input type="checkbox" checked={all}
            onChange={event => { setAll(event.target.checked); setError(""); }} />{t("all")}</label>
          {kind === "maintenance" && <>
            <label className={check}><input type="checkbox" checked={gc} onChange={event => setGc(event.target.checked)} />
              {t("maintenance.gc")}</label>
            <p className={gc ? "text-xs leading-5 text-destructive" : hint}>{t(gc ? "maintenance.gcImpact" : "maintenance.impact")}</p>
          </>}
        </>}
        {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button size="sm" variant="outline" data-safe-focus disabled={pending} onClick={close}>
          {t("cancel")}
        </Button>
        {review && !task && !token && !uncertain && <Button size="sm" variant="ghost" disabled={pending}
          onClick={() => { setReview(false); setError(""); }}>{t("back")}</Button>}
        {uncertain ? <Button size="sm" onClick={() => window.location.reload()}>{t("reload")}</Button>
          : review ? <Button key="confirm" size="sm" variant={dangerous ? "destructive" : "default"}
            className={dangerous ? "border-destructive! bg-destructive/10! text-destructive! hover:bg-destructive/20!" : undefined}
            disabled={pending || demo || (token && !stored)} onClick={() => void confirm()}>
            {pending ? t("working") : confirmLabel}
          </Button> : <Button key="next" type="submit" size="sm" disabled={pending || (token && demo)}>
            {pending ? t("working") : token ? t("token.prepare") : t("next")}
          </Button>}
      </footer>
    </form>
  </dialog>;
}
