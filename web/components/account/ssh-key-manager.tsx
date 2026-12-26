/**
 * [INPUT]: 本人 SSH 公钥摘要、服务端时间和用户在当前表单输入的公钥。
 * [OUTPUT]: 添加 Ed25519 公钥、按 UTC 秒管理到期时间、确认删除和操作反馈。
 * [POS]: 个人设置的 SSH 密钥面板，写入只走同源 BFF，公钥原文不进入列表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { CalendarClock, Check, Fingerprint, KeyRound, Plus, Trash2 } from "lucide-react";
import { DisplayTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { validSshKeyTitle, validSshPublicKey } from "@/lib/account/ssh-key-validation";
import type { PersonalSshKey } from "@/lib/account/ssh-keys";

type Editor = { mode: "add" } | { mode: "expiry" | "delete"; id: string };
const endpoint = "/api/account/ssh-keys";
const field = "block w-full min-w-0 border border-border bg-background px-3 py-2.5 text-sm";
const seconds = () => Math.floor(Date.now() / 1000);

export function SshKeyManager({ keys, now }: { keys: PersonalSshKey[]; now: number }) {
  const t = useTranslations("account.ssh");
  const [rows, setRows] = useState(keys);
  const [time, setTime] = useState(now);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);

  // 已打开的设置页也应在密钥到期时切换状态。
  useEffect(() => {
    const next = rows.reduce((min, { expires }) => expires !== null && expires > time ? Math.min(expires, min) : min, Infinity);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setTime(seconds()), Math.min(86_400_000, Math.max(0, next * 1000 - Date.now())));
    return () => window.clearTimeout(timer);
  }, [time, rows]);

  function show(next: Editor | null) {
    setEditor(next);
    setError("");
    setNotice("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    lock.current = true;
    setPending(true);
    setError("");
    try {
      if (editor.mode === "add") {
        const title = String(data.get("title")).trim();
        const publicKey = String(data.get("publicKey")).trim();
        if (!validSshKeyTitle(title)) return setError("invalidTitle");
        if (!validSshPublicKey(publicKey)) return setError("invalidKey");
        const { key } = await browserWrite<{ key: PersonalSshKey }>(endpoint, "POST", { title, publicKey });
        setRows(previous => [key, ...previous]);
        setNotice("added");
      } else {
        const path = endpoint + "/" + encodeURIComponent(editor.id);
        if (editor.mode === "expiry") {
          const value = String(data.get("expires"));
          const expires = value ? Date.parse(value + "Z") / 1000 : 0;
          if (value && (!Number.isSafeInteger(expires) || expires <= seconds())) return setError("invalidDate");
          const { key } = await browserWrite<{ key: PersonalSshKey }>(path, "PATCH", { expires });
          setRows(previous => previous.map(row => row.id === key.id ? key : row));
          setNotice("updated");
        } else {
          await browserWrite<void>(path, "DELETE", undefined);
          setRows(previous => previous.filter(row => row.id !== editor.id));
          setNotice("deleted");
        }
      }
      setEditor(null);
      setTime(seconds());
    } catch (cause) {
      const kind = cause instanceof WriteFailure ? cause.kind : "unavailable";
      if (kind === "conflict" && editor.mode === "add") setError("duplicate");
      else if (kind === "invalid") setError(editor.mode === "expiry" ? "invalidDate" : "invalidKey");
      else setError(kind === "forbidden" ? "forbidden" : "unavailable");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  const actions = editor && <>
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" className="min-h-11" variant={editor.mode === "delete" ? "destructive" : "default"} disabled={pending}>
        {editor.mode === "delete" ? <Trash2 aria-hidden /> : <Check aria-hidden />}
        {t(editor.mode === "add" ? "add" : editor.mode === "expiry" ? "saveExpiry" : "confirmDelete")}
      </Button>
      <Button variant="outline" className="min-h-11" disabled={pending} onClick={() => show(null)}>{t("cancel")}</Button>
    </div>
  </>;

  return <section className="panel w-full min-w-0 overflow-hidden" aria-labelledby="ssh-heading">
    <header className="panel-heading">
      <h2 id="ssh-heading" className="section-label"><KeyRound aria-hidden />{t("authentication")}
        <span className="font-mono text-muted-foreground">{rows.length}</span>
      </h2>
      <Button disabled={!!editor} className="min-h-11" onClick={() => show({ mode: "add" })}>
        <Plus aria-hidden />{t("new")}
      </Button>
    </header>
    {notice && <p role="status" className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm text-primary sm:px-5">
      <Check size={16} aria-hidden />{t(notice)}
    </p>}
    {editor?.mode === "add" && <form method="post" aria-label={t("new")} autoComplete="off" onSubmit={submit}
      className="grid min-w-0 gap-4 p-4 text-sm sm:p-5">
      <label className="grid min-w-0 gap-2">{t("label")}
        <input className={field} name="title" autoFocus required maxLength={128} disabled={pending} placeholder={t("example")} />
      </label>
      <div className="grid min-w-0 gap-2">
        <label htmlFor="ssh-public-key">{t("publicKey")}</label>
        <textarea id="ssh-public-key" name="publicKey" className={field + " resize-y font-mono text-xs leading-5"}
          placeholder="ssh-ed25519 AAAA…" required rows={4} spellCheck={false} autoCapitalize="none"
          disabled={pending} aria-describedby="ssh-public-key-help" />
        <p id="ssh-public-key-help" className="text-xs leading-5 text-muted-foreground">{t("keyHelp")}</p>
      </div>
      {actions}
    </form>}
    {rows.length === 0 && !editor && <div className="flex flex-col items-center gap-3 px-5 py-10 text-center sm:py-14">
      <div className="grid size-14 place-items-center border border-border bg-card text-primary"><KeyRound size={26} aria-hidden /></div>
      <h3 className="text-lg font-semibold">{t("empty")}</h3>
      <p className="max-w-sm text-sm leading-6 text-muted-foreground">{t("help")}</p>
    </div>}
    {rows.length > 0 && <ul className={"divide-y divide-border" + (editor?.mode === "add" ? " border-t border-border" : "")}>
      {rows.map(row => {
        const expired = row.expires !== null && row.expires > 0 && row.expires <= time;
        const editing = editor && editor.mode !== "add" && editor.id === row.id;
        return <li key={row.id} className="space-y-4 p-4 sm:p-5">
          <div className="flex min-w-0 items-start gap-3">
            <span className="hidden size-10 shrink-0 place-items-center border border-border bg-card text-primary sm:grid"><KeyRound size={18} aria-hidden /></span>
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold [overflow-wrap:anywhere]">{row.title}</h3>
                <span className={expired ? "text-xs text-[var(--amber)]" : "text-xs text-primary"}>{t(expired ? "expired" : "active")}</span>
              </div>
              <div className="flex min-w-0 items-start gap-2 text-xs leading-5 text-muted-foreground">
                <Fingerprint className="mt-0.5 shrink-0" size={15} aria-hidden /><code className="min-w-0 break-all select-all">{row.fingerprint}</code>
              </div>
            </div>
          </div>
          <dl className="grid gap-3 text-xs leading-5 sm:grid-cols-3">
            <div><dt className="text-muted-foreground">{t("created")}</dt><dd><DisplayTime value={String(row.created)} /></dd></div>
            <div><dt className="text-muted-foreground">{t("lastUsed")}</dt><dd>{row.lastUsed ? <DisplayTime value={String(row.lastUsed)} /> : t("unused")}</dd></div>
            <div><dt className="text-muted-foreground">{t("expiration")}</dt><dd>{row.expires === null ? t("beyondLimit") :
              row.expires ? <DisplayTime value={String(row.expires)} /> : t("never")}</dd></div>
          </dl>
          {editing ? <form method="post" onSubmit={submit} aria-label={t(editor.mode === "expiry" ? "edit" : "confirmDelete")}
            className="grid min-w-0 gap-3 border-t border-border pt-4 text-sm">
            {editor.mode === "expiry" ? <>
              <label htmlFor="ssh-expiry">{t("expires")}</label>
              <input type="datetime-local" id="ssh-expiry" name="expires" step={1} max="9999-12-31T23:59:59"
                autoFocus className={field + " max-w-xs"} disabled={pending}
                defaultValue={row.expires ? new Date(row.expires * 1000).toISOString().slice(0, 19) : ""} aria-describedby="ssh-expiry-help" />
              <p id="ssh-expiry-help" className="text-xs leading-5 text-muted-foreground">{t("expiryHelp")}</p>
            </> : <p className="leading-6 [overflow-wrap:anywhere]">{t("deleteWarning", { title: row.title })}</p>}
            {actions}
          </form> : <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="min-h-11" disabled={!!editor} onClick={() => show({ mode: "expiry", id: row.id })}>
              <CalendarClock aria-hidden />{t("edit")}
            </Button>
            <Button variant="ghost" className="min-h-11 text-destructive" disabled={!!editor} onClick={() => show({ mode: "delete", id: row.id })}>
              <Trash2 aria-hidden />{t("delete")}
            </Button>
          </div>}
        </li>;
      })}
    </ul>}
  </section>;
}
