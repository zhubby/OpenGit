/**
 * [INPUT]: 本人凭证公开描述，以及公有平台和自建平台的凭证字段。
 * [OUTPUT]: 凭证列表、名称优先的添加弹窗、逐字段校验与 HTTP 风险提示。令牌仅由添加表单短暂持有。
 * [POS]: 个人凭证管理和导入向导共用，不提供凭证修改或轮换。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Github, Gitlab, Plus, X } from "lucide-react";
import { Select } from "@/components/ui/select";
import { credentialErrors, providers, type CredentialErrors, type Instance, type Provider } from "@/lib/imports/source";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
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
  const [errors, setErrors] = useState<CredentialErrors>({});
  const [error, setError] = useState("");
  const lock = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm aria-invalid:border-destructive";
  const privateHost = provider === "ghes" || provider === "gitlab-self-managed";
  const publicInstance = provider === "github" ? "https://github.com" : provider === "gitlab" ? "https://gitlab.com" : "";

  function closeDialog() {
    setDialog(false);
    setErrors({});
    setError("");
    setProvider("github");
    setInstance("");
    form.current?.reset();
  }

  useEffect(() => {
    if (!dialog) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && !lock.current) closeDialog();
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [dialog]);

  function changeProvider(next: Provider) {
    setProvider(next);
    setErrors({});
    setInstance("");
    setError("");
    const token = form.current?.elements.namedItem("token") as HTMLInputElement | null;
    if (token) token.value = "";
  }

  async function write(method: "POST" | "PATCH", body: object) {
    if (lock.current) return;
    lock.current = true; setPending(true); setError("");
    try {
      const result = await browserWrite<Vault>("/api/account/credentials", method, body);
      setRows(result.credentials); onChange?.(result.credentials);
      notify.success(t(method === "POST" ? "credential_saved" : "credential_removed"));
      setRemove("");
      if (method === "POST") closeDialog();
    } catch (cause) {
      if (cause instanceof WriteFailure && cause.code === "IMPORT_HTTP_DISABLED") {
        setErrors({ instance: "http_disabled" });
      } else {
        setError(cause instanceof WriteFailure ? "credential_" + cause.kind : "unavailable");
      }
    } finally { setPending(false); lock.current = false; }
  }

  function readFields(element: HTMLFormElement) {
    const fields = new FormData(element);
    return {
      provider,
      label: String(fields.get("label") ?? "").trim(),
      instance: privateHost ? String(fields.get("instance") ?? "").trim() : publicInstance,
      token: String(fields.get("token") ?? ""),
    };
  }

  function recheck(event: FormEvent<HTMLFormElement>) {
    setError("");
    if (!Object.keys(errors).length) return;
    const next = credentialErrors(readFields(event.currentTarget), rows);
    if (errors.instance === "http_disabled" && (event.target as HTMLInputElement).name !== "instance") next.instance = errors.instance;
    setErrors(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = readFields(event.currentTarget);
    const next = credentialErrors(input, rows);
    setErrors(next);
    setError("");
    const first = Object.keys(next)[0];
    if (first) {
      (event.currentTarget.elements.namedItem(first) as HTMLInputElement)?.focus();
      return;
    }
    if (rows.length >= 64) { setError("credential_limit"); return; }
    await write("POST", input);
  }

  function feedback(name: keyof CredentialErrors) {
    const key = errors[name];
    return key && <span id={"credential-" + name + "-error"} role="alert" className="leading-5 text-destructive">{t(key)}</span>;
  }

  return <div className="grid min-w-0 gap-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="max-w-2xl text-xs leading-6 text-muted-foreground">{t("credential_help")}</p>
      <Button size="sm" onClick={() => { setDialog(true); setError(""); }}><Plus aria-hidden />{t("add_credential")}</Button>
    </div>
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
        </div> : <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setRemove(row.id); setError(""); }}>{t("remove")}</Button>}
      </li>)}</ul> : <p className="border border-dashed border-border p-4 text-sm text-muted-foreground">{t("no_credentials")}</p>}
    {error && !dialog && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    {dialog && <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={event => { if (!pending && event.target === event.currentTarget) closeDialog(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="credential-dialog-title" className="panel grid max-h-[calc(100dvh-2rem)] w-full min-w-0 max-w-lg gap-4 overflow-y-auto p-5 shadow-2xl sm:p-6">
        <header className="flex items-center justify-between gap-3">
          <h2 id="credential-dialog-title" className="font-semibold">{t("add_credential")}</h2>
          <Button size="icon" variant="ghost" aria-label={t("close")} disabled={pending} onClick={closeDialog}><X aria-hidden /></Button>
        </header>
        <form method="post" ref={form} className="grid min-w-0 gap-4 text-xs" onSubmit={submit} onChange={recheck} noValidate autoComplete="off">
          <label className="grid min-w-0 gap-2">{t("label")}
            <input name="label" className={field} required autoFocus disabled={pending} maxLength={64} autoComplete="off"
              aria-invalid={!!errors.label} aria-describedby={errors.label ? "credential-label-error" : undefined} />
            {feedback("label")}
          </label>
          <Select inline name="provider" label={t("provider")} value={provider} disabled={pending}
            options={providers.map(value => ({ value, label: t("provider_" + value), icon: <ProviderIcon provider={value} /> }))}
            onChange={changeProvider} />
          {privateHost && <label className="grid min-w-0 gap-2">{t("instance")}
            <input name="instance" className={field} required disabled={pending} value={instance} maxLength={1024} type="url"
              placeholder="https://git.example.com" onChange={event => setInstance(event.target.value)}
              aria-invalid={!!errors.instance} aria-describedby={errors.instance ? "credential-instance-error credential-help" : "credential-help"} />
            {feedback("instance")}
            <span id="credential-help" className="grid gap-1 leading-5 text-muted-foreground">
              {t(provider === "ghes" ? "ghes_help" : "instance_help")}
              {provider === "gitlab-self-managed" && instance.trim().startsWith("http://") &&
                <span role="status" className="text-amber-500">{t("http_warning")}</span>}
            </span>
          </label>}
          <label className="grid min-w-0 gap-2">{t("token")}
            <input className={field} name="token" required type="password" disabled={pending} maxLength={4096} autoComplete="new-password"
              aria-invalid={!!errors.token} aria-describedby={errors.token ? "credential-token-error" : undefined} />
            {feedback("token")}
          </label>
          {error && <p role="alert" className="text-destructive">{t(error)}</p>}
          <div className="flex flex-wrap justify-end gap-3"><Button type="button" disabled={pending} variant="outline" onClick={closeDialog}>{t("cancel")}</Button><Button disabled={pending} type="submit">{t("add")}</Button></div>
        </form>
      </section>
    </div>}
  </div>;
}
