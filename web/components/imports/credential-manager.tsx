/**
 * [INPUT]: 本人凭证的公开描述和按平台登记的可用实例。
 * [OUTPUT]: 按平台与实例新增、替换、确认删除令牌，成功后回读描述列表。
 * [POS]: 个人凭证管理和导入向导共用。令牌仅由写表单短暂持有。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Github, Gitlab } from "lucide-react";
import { Select } from "@/components/ui/select";
import { providers, sameInstance, type Instance, type Provider } from "@/lib/imports/source";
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
  const [selected, setSelected] = useState("");
  const sites = initial.instances.filter(site => site.provider === provider);
  const instance = sites.find(site => site.instance === selected)?.instance ?? sites[0]?.instance;
  const privateHost = provider === "ghes" || provider === "gitlab-self-managed";
  const [rows, setRows] = useState(initial.credentials);
  const [edit, setEdit] = useState<Credential | null>(null);
  const [remove, setRemove] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm";
  function changeSite(next: Provider, address = "") {
    setProvider(next);
    setSelected(address);
    setNotice("");
    setError("");
  }
  async function write(method: "POST" | "PATCH", body: object) {
    if (lock.current) return;
    lock.current = true; setPending(true); setError(""); setNotice("");
    try {
      const result = await browserWrite<Vault>("/api/account/credentials", method, body);
      setRows(result.credentials); onChange?.(result.credentials);
      setNotice("credential_saved"); setEdit(null); setRemove(""); form.current?.reset();
    } catch (cause) {
      setError(cause instanceof WriteFailure ? "credential_" + cause.kind : "unavailable");
    } finally { setPending(false); lock.current = false; }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit && !instance) return;
    const fields = new FormData(event.currentTarget);
    const token = fields.get("token");
    const input = event.currentTarget.elements.namedItem("token") as HTMLInputElement;
    input.value = "";
    await write(edit ? "PATCH" : "POST", edit ? { id: edit.id, version: edit.version, token }
      : { provider, instance, label: String(fields.get("label")).trim(), token });
  }
  return <div className="grid min-w-0 gap-5">
    <p className="text-xs leading-6 text-muted-foreground">{t("credential_help")}</p>
    {rows.length > 0 && <ul className="min-w-0 divide-y divide-border border border-border">{rows.map(row =>
      <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
        <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
          <strong>{row.label}</strong>
          <p className="flex items-center gap-2 text-xs text-primary"><ProviderIcon provider={row.provider} />{t("provider_" + row.provider)}</p>
          {row.provider !== "github" && row.provider !== "gitlab" && <p className="text-xs text-muted-foreground">{row.instance}</p>}
        </div>
        {remove === row.id ? <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">{t("confirm_remove")}</span>
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => void write("PATCH", { id: row.id, version: row.version, remove: true })}>{t("remove")}</Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setRemove("")}>{t("cancel")}</Button>
        </div> : <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={pending || !initial.instances.some(site => sameInstance(site, row))}
            onClick={() => { setRemove(""); setEdit(row); setNotice(""); setError(""); }}>{t("rotate")}</Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setEdit(null); setRemove(row.id); setNotice(""); }}>{t("remove")}</Button>
        </div>}
      </li>)}</ul>}
    <form method="post" key={edit?.id ?? "new"} ref={form} className="grid min-w-0 gap-4 text-xs" onSubmit={submit} autoComplete="off">
      {edit ? <p className="[overflow-wrap:anywhere]">{t("provider_" + edit.provider)} · {t("rotating", { label: edit.label, instance: edit.instance })}</p> : <>
        <Select name="provider" label={t("provider")} value={provider} disabled={pending}
          options={providers.map(value => ({ value, label: t("provider_" + value), icon: <ProviderIcon provider={value} /> }))}
          onChange={value => changeSite(value)} />
        {privateHost && (instance
          ? <Select name="instance" label={t("instance")} value={instance} disabled={pending}
              options={sites.map(site => ({ label: site.instance, value: site.instance }))} onChange={value => changeSite(provider, value)} />
          : <p role="status" className="border-l-2 border-primary pl-3 leading-5 text-muted-foreground">{t("no_instances", { platform: t("provider_" + provider) })}</p>)}
        <label className="grid min-w-0 gap-2">{t("label")}<input name="label" className={field} required disabled={!instance || pending} maxLength={64} /></label>
      </>}
      <label className="grid min-w-0 gap-2">{t("token")}<input key={instance} className={field} name="token" required type="password"
        disabled={pending || (!edit && !instance)} maxLength={4096} autoComplete="new-password" /></label>
      {error && <p role="alert" className="text-destructive">{t(error)}</p>}
      {notice && <p role="status" className="text-primary">{t(notice)}</p>}
      <div className="flex flex-wrap gap-3"><Button disabled={pending || (!edit && !instance)} type="submit">{t(edit ? "rotate" : "add")}</Button>
        {edit && <Button type="button" disabled={pending} variant="outline" onClick={() => setEdit(null)}>{t("cancel")}</Button>}</div>
    </form>
  </div>;
}
