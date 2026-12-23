/**
 * [INPUT]: 仓库管理员可见路径和同源 Webhook API。
 * [OUTPUT]: 管理订阅、启停、确认删除与刷新最近投递，撤权时清空敏感视图。
 * [POS]: 远端仓库设置的 Webhooks 标签内容，读取失败不影响常规设置，不自动重试写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { Webhook } from "@/lib/webhooks/contracts";
import { Button } from "@/components/ui/button";
import { WebhookEditor } from "./editor";
import { Deliveries } from "./deliveries";

type Dialog = { type: "create" } | { type: "edit" | "delete"; hook: Webhook };
type Mutation = "POST" | "PATCH" | "DELETE";

async function list(path: string, signal?: AbortSignal): Promise<Webhook[]> {
  const response = await fetch(path, { cache: "no-store", signal });
  if ([401, 403, 404].includes(response.status)) throw new WriteFailure("forbidden");
  if (!response.ok) throw new Error();
  return (await response.json()).data.webhooks;
}

export function WebhookSettings({ repo }: { repo: string }) {
  const t = useTranslations("webhooks");
  const path = `/api/repos/${repo}/webhooks`;
  const [hooks, setHooks] = useState<Webhook[]>();
  const [dialog, setDialog] = useState<Dialog>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    list(path, controller.signal).then(result => {
      if (!controller.signal.aborted) setHooks(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof WriteFailure ? "error_forbidden" : "error_load");
    }).finally(() => {
      if (!controller.signal.aborted) setPending(false);
    });
    return () => controller.abort();
  }, [path]);

  function show(next?: Dialog) {
    setDialog(next);
    setError("");
    setNotice("");
  }

  async function run(change?: { method: Mutation; data: object; hook?: Webhook }) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      if (!change) {
        setHooks(await list(path));
        setNotice("refreshed");
        return;
      }
      const { method, data, hook } = change;
      const input = hook ? { ...data, id: hook.id, version: hook.version } : data;
      if (method === "DELETE") {
        await browserWrite(path, method, input);
        setHooks(current => current?.filter(row => row.id !== hook?.id));
        setNotice("deleted");
      } else {
        const result = await browserWrite<{ webhook: Webhook }>(path, method, input);
        setHooks(current => method === "POST" ? [result.webhook, ...(current ?? [])] :
          current?.map(row => row.id === result.webhook.id ? result.webhook : row));
        setNotice(method === "POST" ? "created" : "saved");
      }
      setDialog(undefined);
    } catch (cause) {
      if (cause instanceof WriteFailure && cause.kind === "forbidden") {
        setDialog(undefined);
        setHooks(undefined);
      }
      setError(cause instanceof WriteFailure ? `error_${cause.kind}` : change ? "error_unavailable" : "error_load");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const locked = pending || !!dialog;
  const alert = error && <p role="alert" className="px-4 py-3 text-sm text-destructive">{t(error)}</p>;
  return <section className="panel" aria-labelledby="webhooks-heading" aria-busy={pending}>
    <div className="panel-heading min-h-16">
      <h2 id="webhooks-heading" className="font-semibold">{t("title")}</h2>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={locked} onClick={() => run()}>{t("refresh")}</Button>
        <Button size="sm" disabled={locked || !hooks || hooks.length >= 20} onClick={() => show({ type: "create" })}>{t("add")}</Button>
      </div>
    </div>
    <p className="px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:px-5">{t("intro")}</p>
    {hooks && hooks.length >= 20 && <p className="px-4 pb-3 text-xs text-[var(--amber)]">{t("limit")}</p>}
    {pending && !hooks && <p role="status" className="px-4 pb-4 text-sm">{t("loading")}</p>}
    {notice && <p role="status" className="px-4 pb-3 text-sm text-primary">{t(notice)}</p>}
    {dialog?.type === "create" && <WebhookEditor pending={pending} cancel={() => show()}
      save={data => run({ method: "POST", data })} />}
    {(!dialog || dialog.type === "create") && alert}
    {!dialog && hooks?.length === 0 && <p className="px-4 pb-4 text-sm sm:px-5">{t("empty")}</p>}
    {hooks?.map(hook => {
      const selected = dialog && dialog.type !== "create" && dialog.hook.id === hook.id;
      return <article key={hook.id} className="grid min-w-0 gap-3 border-t border-border p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="min-w-0 font-mono text-sm">{hook.url}</h3>
          <span className={hook.active ? "text-xs text-primary" : "text-xs text-muted-foreground"}>{t(hook.active ? "enabled" : "disabled")}</span>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {hook.events.length ? hook.events.map(action => <code key={action} className="min-w-0 bg-muted px-2 py-1 [overflow-wrap:anywhere]">{action}</code>) : t("all")}
        </div>
        {hook.needsSecret && <p className="text-xs text-[var(--amber)]">{t("needs_secret")}</p>}
        {selected && dialog.type === "edit" ? <WebhookEditor hook={hook} pending={pending} cancel={() => show()}
          save={data => run({ method: "PATCH", data, hook })} /> :
        selected && dialog.type === "delete" ? <>
          <p className="text-sm text-destructive">{t("delete_warning")}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" disabled={pending}
              onClick={() => run({ method: "DELETE", data: {}, hook })}>{t("confirm")}</Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => show()}>{t("cancel")}</Button>
          </div>
        </> : <>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={locked} onClick={() => show({ type: "edit", hook })}>{t("edit")}</Button>
            <Button size="sm" variant="outline" disabled={locked || hook.needsSecret} onClick={() => run({
              method: "PATCH", hook, data: { url: hook.url, events: hook.events, active: !hook.active },
            })}>{t(hook.active ? "disable" : "enable")}</Button>
            <Button size="sm" variant="destructive" disabled={locked} onClick={() => show({ type: "delete", hook })}>{t("delete")}</Button>
          </div>
          {hook.active && <p className="text-xs text-muted-foreground">{t("disable_warning")}</p>}
        </>}
        {selected && alert}
        <Deliveries deliveries={hook.deliveries} />
      </article>;
    })}
  </section>;
}
