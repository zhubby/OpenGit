/**
 * [INPUT]: 本人凭证公开描述，以及公有平台和自建平台的凭证字段。
 * [OUTPUT]: 凭证列表、添加弹窗和确认删除操作。令牌仅由添加表单短暂持有。
 * [POS]: 个人凭证管理和导入向导共用，不提供凭证修改或轮换。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Github, Gitlab, Plus, X } from "lucide-react";
import { Select } from "@/components/ui/select";
import { providers, type Instance, type Provider } from "@/lib/imports/source";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { Credential } from "@/lib/imports/storage";

function ProviderIcon({ provider }: { provider: Provider }) {
  const Icon = provider === "github" || provider === "ghes" ? Github : Gitlab;
  return <Icon aria-hidden className="size-4" />;
}

export type Vault = { instances: Instance[]; credentials: Credential[] };
export function CredentialManager({ initial, onChange }: { initial: Vault; onChange?: (credentials: Credential[]) => void }) {
  const t = useTranslations("imports");
  const [provider, setProvider] = useState<Provider>("github");
  const [instance, setInstance] = useState("");
  const [rows, setRows] = useState(initial.credentials);
  const [dialog, setDialog] = useState(false);
  const [remove, setRemove] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm";
  const privateHost = provider === "ghes" || provider === "gitlab-self-managed";
  const publicInstance = provider === "github" ? "https://github.com" : provider === "gitlab" ? "https://gitlab.com" : "";

  function closeDialog() {
    setDialog(false);
    setError("");
    setProvider("github");
    setInstance("");
    form.current?.reset();
  }

  useEffect(() => {
    if (!dialog) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") closeDialog();
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [dialog, pending]);

  function changeProvider(next: Provider) {
    setProvider(next);
    setInstance("");
    setError("");
    const token = form.current?.elements.namedItem("token") as HTMLInputElement | null;
    if (token) token.value = "";
  }

  async function write(method: "POST" | "PATCH", body: object) {
    if (lock.current) return;
    lock.current = true; setPending(true); setError(""); setNotice("");
    try {
      const result = await browserWrite<Vault>("/api/account/credentials", method, body);
      setRows(result.credentials); onChange?.(result.credentials);
      setNotice(method === "POST" ? "credential_saved" : "credential_removed");
      setRemove("");
      if (method === "POST") closeDialog();
    } catch (cause) {
      setError(cause instanceof WriteFailure ? "credential_" + cause.kind : "unavailable");
    } finally { setPending(false); lock.current = false; }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const token = fields.get("token");
    const label = String(fields.get("label") ?? "").trim();
    const address = privateHost ? String(fields.get("instance") ?? "").trim() : publicInstance;
    const input = event.currentTarget.elements.namedItem("token") as HTMLInputElement;
    input.value = "";
    if (!address) { setError("credential_invalid"); return; }
    await write("POST", { provider, instance: address, label, token });
  }

  return <div className="grid min-w-0 gap-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="max-w-2xl text-xs leading-6 text-muted-foreground">{t("credential_help")}</p>
      <Button size="sm" onClick={() => { setDialog(true); setNotice(""); setError(""); }}><Plus aria-hidden />{t("add_credential")}</Button>
    </div>
    {notice && <p role="status" className="text-sm text-primary">{t(notice)}</p>}
    {rows.length > 0 ? <ul className="min-w-0 divide-y divide-border border border-border">{rows.map(row =>
      <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
        <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
          <strong>{row.label}</strong>
          <p className="flex items-center gap-2 text-xs text-primary"><ProviderIcon provider={row.provider} />{t("provider_" + row.provider)}</p>
          <p className="text-xs text-muted-foreground">{row.instance}</p>
        </div>
        {remove === row.id ? <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">{t("confirm_remove")}</span>
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => void write("PATCH", { id: row.id, version: row.version, remove: true })}>{t("remove")}</Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setRemove("")}>{t("cancel")}</Button>
        </div> : <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setRemove(row.id); setNotice(""); setError(""); }}>{t("remove")}</Button>}
      </li>)}</ul> : <p className="border border-dashed border-border p-4 text-sm text-muted-foreground">{t("no_credentials")}</p>}
    {error && !dialog && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    {dialog && <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) closeDialog(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="credential-dialog-title" className="panel grid w-full max-w-lg gap-4 p-5 shadow-2xl sm:p-6">
        <header className="flex items-center justify-between gap-3">
          <h2 id="credential-dialog-title" className="font-semibold">{t("add_credential")}</h2>
          <Button size="icon" variant="ghost" aria-label={t("close")} disabled={pending} onClick={closeDialog}><X aria-hidden /></Button>
        </header>
        <form method="post" ref={form} className="grid min-w-0 gap-4 text-xs" onSubmit={submit} autoComplete="off">
          <Select name="provider" label={t("provider")} value={provider} disabled={pending}
            options={providers.map(value => ({ value, label: t("provider_" + value), icon: <ProviderIcon provider={value} /> }))}
            onChange={changeProvider} />
          {privateHost && <label className="grid min-w-0 gap-2">{t("instance")}
            <input name="instance" className={field} required disabled={pending} value={instance} maxLength={1024} type="url" placeholder="https://git.example.com" onChange={event => setInstance(event.target.value)} />
            <span className="text-muted-foreground">{t("instance_help")}</span>
          </label>}
          <label className="grid min-w-0 gap-2">{t("label")}<input name="label" className={field} required disabled={pending} maxLength={64} autoComplete="off" /></label>
          <label className="grid min-w-0 gap-2">{t("token")}<input className={field} name="token" required type="password" disabled={pending} maxLength={4096} autoComplete="new-password" /></label>
          {error && <p role="alert" className="text-destructive">{t(error)}</p>}
          <div className="flex flex-wrap justify-end gap-3"><Button type="button" disabled={pending} variant="outline" onClick={closeDialog}>{t("cancel")}</Button><Button disabled={pending} type="submit">{t("add")}</Button></div>
        </form>
      </section>
    </div>}
  </div>;
}
