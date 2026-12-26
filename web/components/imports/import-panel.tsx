/**
 * [INPUT]: 本人可用的第三方凭证、来源仓库列表和目标所有者。
 * [OUTPUT]: 凭证优先的仓库导入表单，来源默认分支沿用第三方仓库。
 * [POS]: 导入页面主交互，凭证由 BFF 保管，浏览器只接收仓库摘要。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Select } from "@/components/ui/select";
import type { dashboard } from "@/lib/imports/api";
import type { Report } from "@/lib/imports/jobs";

type Initial = Awaited<ReturnType<typeof dashboard>>;
type SourceRepository = { id: string; owner: string; name: string; fullName: string; source: string; branch: string; description: string; private: boolean };
const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm";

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
  const selected = repositories.find(row => row.id === repositoryId);

  async function chooseCredential(id: string) {
    setCredentialId(id);
    setRepositories([]);
    setRepositoryId("");
    setName("");
    setBranch("");
    setError("");
    setNotice("");
    if (!id) return;
    setLoadingRepositories(true);
    try {
      const response = await fetch(`/api/imports/repositories?credentialId=${encodeURIComponent(id)}`, { cache: "no-store" });
      const result = await response.json() as { data?: { repositories?: SourceRepository[] }; error?: { message?: string } };
      if (!response.ok || !Array.isArray(result.data?.repositories)) throw new Error(result.error?.message || "unavailable");
      setRepositories(result.data.repositories);
      if (!result.data.repositories.length) setNotice(t("no_source_repositories"));
    } catch { setError("repositories_unavailable"); }
    finally { setLoadingRepositories(false); }
  }

  function chooseRepository(id: string) {
    const next = repositories.find(row => row.id === id);
    setRepositoryId(id);
    setName(next?.name ?? "");
    setBranch(next?.branch ?? "");
    setNotice("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locks.current || !selected || !credentialId) return;
    locks.current = true;
    setPendingForm(true);
    setError("");
    setNotice("");
    try {
      const data = { source: selected.source, owner, name, branch: branch || selected.branch, credentialId, history };
      await browserWrite<{ job: Report }>("/api/imports", "POST", data, crypto.randomUUID());
      setNotice("import_started");
    } catch (cause) { setError(cause instanceof WriteFailure ? "request_" + cause.kind : "unavailable"); }
    finally { locks.current = false; setPendingForm(false); }
  }

  return <>
    <p className="text-sm leading-6 text-muted-foreground">{t("intro")}</p>
    {!initial.enabled ? <p role="alert" className="panel p-4 text-sm">{t("disabled")}</p> :
      <form className="panel grid min-w-0 gap-5 p-4 text-xs sm:p-6" method="post" onSubmit={submit}>
        <div className="grid gap-2">
          <Select name="credentialId" label={t("credential_first")} value={credentialId} onChange={chooseCredential}
            options={[{ value: "", label: t("select_credential") }, ...initial.credentials.map(row => ({ value: row.id, label: `${row.label} · ${t("provider_" + row.provider)}` }))]} />
          <p className="text-[11px] leading-5 text-muted-foreground">{t("credential_select_help")}</p>
        </div>
        {credentialId && <div className="grid gap-2">
          <Select name="sourceRepository" label={t("source_repository")} value={repositoryId} onChange={chooseRepository}
            options={[{ value: "", label: loadingRepositories ? t("loading_repositories") : t("select_source_repository") }, ...repositories.map(row => ({ value: row.id, label: `${row.fullName} · ${row.branch}` }))]} />
          {selected?.description && <p className="text-[11px] leading-5 text-muted-foreground">{selected.description}</p>}
        </div>}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <Select name="owner" label={t("owner")} value={owner} onChange={setOwner}
            options={initial.owners.map(value => ({ value, label: value }))} />
          <label className="grid min-w-0 gap-2">{t("name")}<input name="name" className={field} required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        </div>
        <label className="grid min-w-0 gap-2">{t("branch")}
          <input name="branch" className={field} maxLength={240} value={branch} readOnly={Boolean(selected)} placeholder={t("source_default_branch")} />
          <span className="text-[11px] leading-5 text-muted-foreground">{t("branch_help")}</span>
        </label>
        <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" name="history" checked={history} onChange={event => setHistory(event.target.checked)} />{t("history")}</label>
        <p className="leading-5 text-muted-foreground">{t("history_help")}</p>
        {error && <p role="alert" className="text-destructive">{t(error)}</p>}
        {notice && <p role="status" className="text-primary">{t(notice)}</p>}
        <div><Button type="submit" disabled={!selected || !credentialId || pendingForm || loadingRepositories}>{t("preview")}</Button></div>
      </form>}
  </>;
}
