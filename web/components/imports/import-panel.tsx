/**
 * [INPUT]: 本人可用的第三方凭证、来源仓库列表、目标所有者、未结束任务和可选的通知目标。
 * [OUTPUT]: 来源列表独立重试、默认分支自动检测提示、导入预检、确认、取消和从通知恢复的单项重试。
 * [POS]: 导入页面主交互，凭证由 BFF 保管，结束的任务只保留版本号以拦截迟到的轮询。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useCallback, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useDemo } from "@/components/demo-state";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { asFailure, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { Select } from "@/components/ui/select";
import { pathPart } from "@/lib/resource-routes";
import type { dashboard } from "@/lib/imports/api";
import type { Report } from "@/lib/imports/jobs";
import { canRetry, isFinished } from "@/lib/imports/stages";
import { ImportTask, useImportWrite } from "./import-task";

type Initial = Awaited<ReturnType<typeof dashboard>>;
type SourceRepository = { id: string; owner: string; name: string; fullName: string; source: string; branch: string; description: string; private: boolean };
const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm";

const validationMessages = new Map([
  ["IMPORT_CREDENTIAL_MISMATCH", "credential_mismatch"],
  ["IMPORT_SOURCE_INVALID", "source_invalid"],
  ["IMPORT_NAME_INVALID", "name_invalid"],
  ["IMPORT_OWNER_INVALID", "owner_invalid"],
  ["IMPORT_BRANCH_INVALID", "branch_invalid"],
]);

export function ImportPanel({ initial, linked }: { initial: Initial; linked?: Report | null }) {
  const t = useTranslations("imports");
  const notifications = useTranslations("notifications");
  const { refreshNotifications } = useDemo();
  const [credentialId, setCredentialId] = useState("");
  const [repositories, setRepositories] = useState<SourceRepository[]>([]);
  const [repositoryId, setRepositoryId] = useState("");
  const [owner, setOwner] = useState(initial.owners[0] ?? "");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [history, setHistory] = useState(false);
  const [loadingRepositories, setLoadingRepositories] = useState(false);
  const [repositoryFailure, setRepositoryFailure] = useState<WriteFailure>();
  const linkedFinished = !!linked && isFinished(linked.state) && !canRetry(linked.state);
  const [jobs, setJobs] = useState(() => {
    if (!linked) return initial.jobs;
    const others = initial.jobs.filter(job => job.id !== linked.id);
    return linkedFinished ? others : [linked, ...others];
  });
  const versions = useRef(new Map(jobs.map(job => [job.id, job.version])));
  const [hasResult, setHasResult] = useState(linkedFinished);
  const { pending: pendingForm, send } = useImportWrite();
  const [error, setError] = useState("");
  const [failure, setFailure] = useState<WriteFailure>();
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const [checking, setChecking] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [notice, setNotice] = useState("");
  const repositoryRequest = useRef<AbortController | null>(null);
  const selected = repositories.find(row => row.id === repositoryId);

  // 轮询与写入都可能返回同一个任务。保留操作中的卡片位置，忽略迟到的旧版本。
  const update = useCallback((job: Report) => {
    if ((versions.current.get(job.id) ?? 0) >= job.version) return;
    versions.current.set(job.id, job.version);
    if (isFinished(job.state)) {
      setJobs(rows => rows.filter(row => row.id !== job.id));
      setNotice(current => current === "import_started" ? "" : current);
      setHasResult(true);
      void refreshNotifications().catch(() => {});
      return;
    }
    setJobs(rows => rows.some(row => row.id === job.id)
      ? rows.map(row => row.id === job.id ? job : row)
      : [job, ...rows]);
  }, [refreshNotifications]);

  async function chooseCredential(id: string) {
    repositoryRequest.current?.abort();
    setRepositoryFailure(undefined);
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
      if (!response.ok) throw await readFailure(response);
      const result = await response.json() as { data?: { repositories?: SourceRepository[] } };
      if (controller.signal.aborted) return;
      if (!Array.isArray(result.data?.repositories)) throw new Error();
      setRepositories(result.data.repositories);
      if (!result.data.repositories.length) setNotice("no_source_repositories");
    } catch (cause) { if (!controller.signal.aborted) setRepositoryFailure(asFailure(cause)); }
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

  async function checkJobs() {
    if (checking || (failure?.retryAt ?? 0) > Date.now()) return;
    setChecking(true);
    try {
      const response = await fetch("/api/imports", { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const { data } = await response.json() as { data: Initial };
      for (const job of data.jobs.slice().reverse()) {
        if (!isFinished(job.state) || versions.current.has(job.id)) update(job);
      }
      setFailure(undefined);
      setNeedsCheck(false);
      setNotice("verify_preview");
    } catch (cause) { setFailure(asFailure(cause)); }
    finally { setChecking(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingForm || !selected || !credentialId || needsCheck || (failure?.retryAt ?? 0) > Date.now()) return;
    setFailure(undefined);
    setNotice("");
    if (!pathPart(name)) {
      setError("name_invalid");
      (event.currentTarget.elements.namedItem("name") as HTMLInputElement).focus();
      return;
    }
    setError("");
    try {
      const data = { source: selected.source, owner, name, branch: branch || selected.branch, credentialId, history };
      const job = await send("/api/imports", data);
      if (!job) return;
      update(job);
      if (!isFinished(job.state)) {
        setHasResult(false);
        setNotice("import_started");
      }
    } catch (cause) {
      const problem = asFailure(cause);
      const validation = validationMessages.get(problem.code ?? "");
      if (validation) setError(validation);
      else {
        setFailure(problem);
        setNeedsCheck(problem.uncertain);
      }
    }
  }

  if (failure?.kind === "forbidden") return <RequestFailure failure={failure} />;
  const task = (job: Report) => <ImportTask key={job.id} job={job} enabled={initial.enabled}
    organization={job.owner !== initial.owners[0]} onUpdate={update} />;
  const target = jobs.find(job => job.id === linked?.id);
  const pending = jobs.filter(job => job !== target);
  return <>
    {linked === null && <p role="alert" className="mb-4 text-sm text-muted-foreground">{t("job_unavailable")}</p>}
    {target && <div className="mb-6">{task(target)}</div>}
    {!initial.enabled ? <p role="alert" className="panel p-4 text-sm">{t("disabled")}</p> :
      <form className="panel grid min-w-0 gap-5 p-4 text-xs sm:p-6" method="post" noValidate onSubmit={submit}>
        <div className="grid gap-2">
          <Select name="credentialId" disabled={pendingForm} label={t("credential_first")} value={credentialId} onChange={chooseCredential}
            options={[{ value: "", label: t("select_credential") }, ...initial.credentials.map(row => ({ value: row.id, label: `${row.label} · ${t("provider_" + row.provider)}` }))]} />
          {!initial.credentials.length && <Link className="terminal-link" href="/account/credentials">{t("open_credentials")}</Link>}
          {initial.credentials.find(row => row.id === credentialId)?.instance.startsWith("http://") &&
            <p role="status" className="leading-5 text-amber-500">{t("http_warning")}</p>}
        </div>
        {credentialId && <div className="grid gap-2">
          <Select name="sourceRepository" disabled={pendingForm || loadingRepositories || !repositories.length} label={t("source_repository")} value={repositoryId} onChange={chooseRepository}
            options={[{ value: "", label: loadingRepositories ? t("loading_repositories") : t("select_source_repository") }, ...repositories.map(row => ({ value: row.id, label: `${row.fullName} · ${row.branch || t("automatic")}` }))]} />
          {repositoryFailure && <RequestFailure failure={repositoryFailure}
            message={repositoryFailure.code === "IMPORT_SOURCE_DENIED" ? t("repositories_denied") : t("repositories_unavailable")}
            onRetry={() => void chooseCredential(credentialId)} />}
          {repositoryFailure?.code === "IMPORT_SOURCE_BLOCKED" && <p>{t("repositories_blocked")}</p>}
          {repositoryFailure?.code === "IMPORT_SOURCE_DENIED" && <Link className="terminal-link" href="/account/credentials">{t("open_credentials")}</Link>}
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
          <span className="text-[11px] leading-5 text-muted-foreground">{t(selected && !branch ? "branch_detect" : "branch_help")}</span>
        </label>
        <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" name="history" disabled={pendingForm} checked={history} onChange={event => setHistory(event.target.checked)} />{t("history")}</label>
        <p className="leading-5 text-muted-foreground">{t("history_help")}</p>
        {error && error !== "name_invalid" && <p role="alert" className="text-destructive">{t(error)}</p>}
        {failure && <RequestFailure failure={failure} message={failure.uncertain ? t("verify_preview") : undefined}
          onRetry={needsCheck && !checking ? checkJobs : undefined} />}
        {needsCheck && failure?.uncertain && <Button type="button" variant="outline" disabled={checking || waiting} onClick={checkJobs}>{t("check_jobs")}</Button>}
        {notice && <p role="status" className="text-primary">{t(notice)}</p>}
        <div><Button type="submit" disabled={!selected || !credentialId || pendingForm || loadingRepositories || needsCheck || waiting}>{t("preview")}</Button></div>
      </form>}
    {hasResult && <p role="status" className="mt-4 text-sm text-muted-foreground">{t("result_inbox")}{" "}
      <Link className="terminal-link" href="/notifications">{notifications("view_inbox")}</Link>
    </p>}
    {pending.length > 0 && <div className="mt-6 grid min-w-0 gap-4">{pending.map(task)}</div>}
  </>;
}
