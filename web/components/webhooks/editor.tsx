/**
 * [INPUT]: 可选的既有订阅与管理员表单输入。
 * [OUTPUT]: 新建或带版本的完整更新参数，提交后立即清空签名密钥输入框。
 * [POS]: Webhook 编辑器，显式选择全部事件，避免清空勾选时意外扩大投递范围。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { Webhook } from "@/lib/webhooks/contracts";
import { validEvents, validSecret, validTarget } from "@/lib/webhooks/validation";

const common = ["push", "issue.created", "item.updated", "comment", "mr.created", "mr.merged", "review", "check", "release"];
const fieldClass = "mt-1.5 block w-full min-w-0 border border-border bg-background p-2.5 font-mono text-sm";
const hintClass = "mt-1.5 text-xs leading-relaxed text-muted-foreground";
type Props = {
  hook?: Webhook;
  pending: boolean;
  cancel: () => void;
  save: (data: { url: string; secret: string; events: string[]; active: boolean }) => void;
};

export function WebhookEditor({ hook, pending, cancel, save }: Props) {
  const t = useTranslations("webhooks");
  const initial = hook?.events ?? ["push"];
  const [all, setAll] = useState(initial.length === 0);
  const [selected, setSelected] = useState(initial.filter(action => common.includes(action)));
  const [custom, setCustom] = useState(initial.filter(action => !common.includes(action)).join(", "));
  const [url, setUrl] = useState(hook?.url ?? "");
  const [active, setActive] = useState(hook?.active ?? true);
  const [error, setError] = useState("");
  const key = useRef<HTMLInputElement>(null);
  const keepSecret = !!hook && !hook.needsSecret;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !key.current) return;
    const secret = key.current.value;
    const extra = custom.trim() ? custom.split(",").map(value => value.trim()) : [];
    const events = all ? [] : [...new Set([...selected, ...extra])];
    if (!validTarget(url)) return setError(t("invalid_url"));
    if (!validSecret(secret, keepSecret)) return setError(t("invalid_secret"));
    if (!all && events.length === 0) return setError(t("no_events"));
    if (!validEvents(events)) return setError(t("invalid_events"));
    setError("");
    key.current.value = "";
    save({ url, events, active, secret });
  }

  return <form className="border-b border-border bg-background/50 p-4 sm:p-5" onSubmit={submit} onChange={() => setError("")}>
    <fieldset disabled={pending} className="grid min-w-0 gap-5 text-sm">
      <legend className="mb-4 font-semibold text-primary">{t(hook ? "edit_heading" : "add")}</legend>
      <div>
        <label htmlFor="webhook-url">{t("url")}</label>
        <input className={fieldClass} id="webhook-url" type="url" required maxLength={2048} value={url}
          aria-describedby="webhook-url-hint" placeholder="https://ci.example.org/events" spellCheck={false}
          onChange={event => setUrl(event.target.value)} />
        <p className={hintClass} id="webhook-url-hint">{t("url_hint")}</p>
      </div>
      <div>
        <label htmlFor="webhook-secret">{t("secret")}</label>
        <input className={fieldClass} id="webhook-secret" ref={key} type="password" required={!keepSecret}
          aria-describedby="webhook-secret-hint" maxLength={1024} autoComplete="new-password" />
        <p className={hintClass} id="webhook-secret-hint">{t(keepSecret ? "edit_secret_hint" : "secret_hint")}</p>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-2">{t("events")}</legend>
        <label className="flex items-center gap-2 py-1"><input type="checkbox" checked={all}
          onChange={event => setAll(event.target.checked)} />{t("all")}</label>
        <div className="my-3 grid gap-x-3 gap-y-2 sm:grid-cols-3">
          {common.map(action => <label key={action} className="flex items-center gap-2 font-mono text-xs">
            <input type="checkbox" disabled={all} checked={all || selected.includes(action)}
              onChange={event => setSelected(event.target.checked ? [...selected, action] : selected.filter(item => item !== action))} />
            {action}
          </label>)}
        </div>
        <label htmlFor="webhook-custom">{t("custom")}</label>
        <input className={fieldClass} disabled={all} id="webhook-custom" value={custom} spellCheck={false}
          aria-describedby="webhook-events-hint" placeholder="wiki.created, discussion.closed"
          onChange={event => setCustom(event.target.value)} />
        <p className={hintClass} id="webhook-events-hint">{t("events_hint")}</p>
      </fieldset>
      <label className="flex items-center gap-2"><input type="checkbox" checked={active}
        onChange={event => setActive(event.target.checked)} />{t("active")}</label>
      {hook && <p className="text-xs text-[var(--amber)]">{t("update_warning")}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>{t(pending ? "saving" : hook ? "save" : "create")}</Button>
        <Button variant="outline" disabled={pending} onClick={cancel}>{t("cancel")}</Button>
      </div>
    </fieldset>
  </form>;
}
