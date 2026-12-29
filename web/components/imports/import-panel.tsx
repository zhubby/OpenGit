/**
 * [INPUT]: 本人可用的第三方凭证、来源仓库列表和目标所有者。
 * [OUTPUT]: 凭证优先的仓库导入表单，隔离切换凭证前的响应并按字段提示预检错误。
 * [POS]: 导入页面主交互，凭证由 BFF 保管，浏览器只接收仓库摘要。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Select } from "@/components/ui/select";
import { pathPart } from "@/lib/resource-routes";
import type { dashboard } from "@/lib/imports/api";
import type { Report } from "@/lib/imports/jobs";

type Initial = Awaited<ReturnType<typeof dashboard>>;
type SourceRepository = { id: string; owner: string; name: string; fullName: string; source: string; branch: string; description: string; private: boolean };
const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm";

const validationMessages = new Map([
  ["IMPORT_HTTP_DISABLED", "http_disabled"],
  ["IMPORT_CREDENTIAL_MISMATCH", "credential_mismatch"],
  ["IMPORT_SOURCE_INVALID", "source_invalid"],
  ["IMPORT_NAME_INVALID", "name_invalid"],
  ["IMPORT_OWNER_INVALID", "owner_invalid"],
  ["IMPORT_BRANCH_INVALID", "branch_invalid"],
]);

export function ImportPanel({ initial }: { initial: Initial }) {
  const t = useTranslations("imports");
  const [credentialId, setCredentialId] = useState("");
  const [repositories, setRepositories] = useState<SourceRepository[]>([]);
  const [repositoryId, setRepositoryId] = useState("");
  const [owner, setOwner] = useState(initial.owners[0] ?? "");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [history, setHistory] = useState(false);
  const [loadingRepositories, setLoadingRepositories] = useState(false);
  const [pendingForm, setPendingForm] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const locks = useRef(false);
  const repositoryRequest = useRef<AbortController | null>(null);
  const selected = repositories.find(row => row.id === repositoryId);

  async function chooseCredential(id: string) {
    repositoryRequest.current?.abort();
    setCredentialId(id);
    setRepositories([]);
    setRepositoryId("");
    setName("");
    setBranch("");
    setError("");
    setNotice("");
    setLoadingRepositories(Boolean(id));
    if (!id) return;
    const controller = new AbortController();
    repositoryRequest.current = controller;
    try {
      const response = await fetch(`/api/imports/repositories?credentialId=${encodeURIComponent(id)}`, { cache: "no-store", signal: controller.signal });
      const result = await response.json() as { data?: { repositories?: SourceRepository[] }; error?: { code?: string } };
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(result.data?.repositories)) {
        setError(result.error?.code === "IMPORT_HTTP_DISABLED" ? "http_disabled" : "repositories_unavailable");
        return;
      }
      setRepositories(result.data.repositories);
      if (!result.data.repositories.length) setNotice("no_source_repositories");
    } catch { if (!controller.signal.aborted) setError("repositories_unavailable"); }
    finally { if (!controller.signal.aborted) setLoadingRepositories(false); }
  }

  function chooseRepository(id: string) {
    const next = repositories.find(row => row.id === id);
    setError("");
    setRepositoryId(id);
    setName(next?.name ?? "");
    setBranch(next?.branch ?? "");
    setNotice("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locks.current || !selected || !credentialId) return;
    setNotice("");
    if (!pathPart(name)) {
      setError("name_invalid");
      (event.currentTarget.elements.namedItem("name") as HTMLInputElement).focus();
      return;
    }
    locks.current = true;
    setPendingForm(true);
    setError("");
    try {
      const data = { source: selected.source, owner, name, branch: branch || selected.branch, credentialId, history };
      await browserWrite<{ job: Report }>("/api/imports", "POST", data, crypto.randomUUID());
      setNotice("import_started");
    } catch (cause) {
      setError(cause instanceof WriteFailure ? validationMessages.get(cause.code ?? "") ?? "request_" + cause.kind : "unavailable");
    }
    finally { locks.current = false; setPendingForm(false); }
  }

  return <>
    <p className="text-sm leading-6 text-muted-foreground">{t("intro")}</p>
    {!initial.enabled ? <p role="alert" className="panel p-4 text-sm">{t("disabled")}</p> :
      <form className="panel grid min-w-0 gap-5 p-4 text-xs sm:p-6" method="post" noValidate onSubmit={submit}>
        <div className="grid gap-2">
          <Select name="credentialId" disabled={pendingForm} label={t("credential_first")} value={credentialId} onChange={chooseCredential}
            options={[{ value: "", label: t("select_credential") }, ...initial.credentials.map(row => ({ value: row.id, label: `${row.label} · ${t("provider_" + row.provider)}` }))]} />
          <p className="text-[11px] leading-5 text-muted-foreground">{t("credential_select_help")}</p>
          {initial.credentials.find(row => row.id === credentialId)?.instance.startsWith("http://") &&
            <p role="status" className="leading-5 text-amber-500">{t("http_warning")}</p>}
        </div>
        {credentialId && <div className="grid gap-2">
          <Select name="sourceRepository" disabled={pendingForm || loadingRepositories} label={t("source_repository")} value={repositoryId} onChange={chooseRepository}
            options={[{ value: "", label: loadingRepositories ? t("loading_repositories") : t("select_source_repository") }, ...repositories.map(row => ({ value: row.id, label: `${row.fullName} · ${row.branch}` }))]} />
          {selected?.description && <p className="text-[11px] leading-5 text-muted-foreground">{selected.description}</p>}
        </div>}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <Select name="owner" disabled={pendingForm} label={t("owner")} value={owner} onChange={value => { setOwner(value); setError(""); }}
            options={initial.owners.map(value => ({ value, label: value }))} />
          <label className="grid min-w-0 gap-2">{t("name")}
            <input name="name" className={field} required disabled={pendingForm} maxLength={80} value={name}
              aria-invalid={error === "name_invalid"} aria-describedby={error === "name_invalid" ? "import-name-error" : undefined}
              onChange={event => { setName(event.target.value); setError(""); setNotice(""); }} />
            {error === "name_invalid" && <span role="alert" id="import-name-error" className="leading-5 text-destructive">{t(error)}</span>}
          </label>
        </div>
        <label className="grid min-w-0 gap-2">{t("branch")}
          <input name="branch" className={field} maxLength={240} value={branch} readOnly placeholder={t("source_default_branch")} />
          <span className="text-[11px] leading-5 text-muted-foreground">{t("branch_help")}</span>
        </label>
        <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" name="history" disabled={pendingForm} checked={history} onChange={event => setHistory(event.target.checked)} />{t("history")}</label>
        <p className="leading-5 text-muted-foreground">{t("history_help")}</p>
        {error && error !== "name_invalid" && <p role="alert" className="text-destructive">{t(error)}</p>}
        {notice && <p role="status" className="text-primary">{t(notice)}</p>}
        <div><Button type="submit" disabled={!selected || !credentialId || pendingForm || loadingRepositories}>{t("preview")}</Button></div>
      </form>}
  </>;
}
