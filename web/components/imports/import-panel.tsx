/**
 * [INPUT]: 本人任务摘要、可用凭证描述、允许的平台与实例和目标主体。
 * [OUTPUT]: 导入、确认、重试、取消与已核验结果。
 * [POS]: 按平台与实例过滤来源凭证，导入页面仅提交凭证 ID，当前用户令牌由个人凭证管理单独处理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import { Select } from "@/components/ui/select";
import { parseSource, sameInstance } from "@/lib/imports/source";
import type { dashboard } from "@/lib/imports/api";
import type { Report, JobAction } from "@/lib/imports/jobs";
import { CredentialManager } from "./credential-manager";
import { instances } from "@/lib/imports/instances";

type Initial = Awaited<ReturnType<typeof dashboard>>;
const running = (job: Report) => ["queued", "checking", "downloading", "creating", "publishing", "verifying", "history"].includes(job.state);
function upsert(rows: Report[], job: Report) {
  const existing = rows.find(r => r.id === job.id);
  if (existing && existing.version >= job.version) return rows;
  return [job, ...rows.filter(row => row.id !== job.id)].slice(0, 50);
}
const field = "block w-full min-w-0 border border-border bg-background p-3 text-sm";
export function ImportPanel({ initial }: { initial: Initial }) {
  const t = useTranslations("imports");
  const [rows, setRows] = useState(initial.jobs);
  const [credentials, setCredentials] = useState(initial.credentials);
  const [availableInstances, setAvailableInstances] = useState(initial.instances);
  const [credentialId, setCredentialId] = useState("");
  const [owner, setOwner] = useState(initial.owners[0]);
  const [source, setSource] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState(false);
  const [pendingForm, setPendingForm] = useState(false);
  const [pendingJobs, setPendingJobs] = useState<Set<string>>(() => new Set());
  const locks = useRef(new Set<string>());
  const last = useRef(new Map<string, { request: string; key: string }>());
  const parsed = parseSource(source, availableInstances);
  const matching = credentials.filter(c => sameInstance(c, parsed));
  const activeIds = rows.filter(running).map(row => row.id).join(",");
  useEffect(() => {
    const ids = activeIds ? activeIds.split(",") : [];
    if (!ids.length) return;
    const controller = new AbortController();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    async function poll(id: string) {
      try {
        const response = await fetch("/api/imports/" + id, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = (await response.json()).data as {job: Report};
        if (controller.signal.aborted) return;
        setRows(previous => upsert(previous, data.job));
        setSyncError(false);
        if (running(data.job)) timers.set(id, setTimeout(() => void poll(id), 1400));
      } catch {
        if (!controller.signal.aborted) { setSyncError(true); timers.set(id, setTimeout(() => void poll(id), 7000)); }
      }
    }
    ids.forEach(id => timers.set(id, setTimeout(() => void poll(id), 800)));
    return () => { timers.forEach(timer => clearTimeout(timer)); controller.abort(); };
  }, [activeIds]);

  async function send(scope: string, path: string, data: object) {
    if (locks.current.has(scope)) return;
    locks.current.add(scope);
    if (scope === "new") setPendingForm(true); else setPendingJobs(previous => new Set(previous).add(scope));
    setError("");
    const request = path + JSON.stringify(data);
    const previous = last.current.get(scope);
    if (!previous || request !== previous.request) last.current.set(scope, { request, key: crypto.randomUUID() });
    try {
      const { job } = await browserWrite<{job: Report}>(path, "POST", data, last.current.get(scope)!.key);
      setRows(previous => upsert(previous, job));
      last.current.delete(scope);
    } catch (cause) { setError(cause instanceof WriteFailure ? "request_" + cause.kind : "unavailable"); }
    finally {
      locks.current.delete(scope);
      if (scope === "new") setPendingForm(false);
      else setPendingJobs(previous => { const next = new Set(previous); next.delete(scope); return next; });
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsed) return;
    const data = new FormData(event.currentTarget);
    void send("new", "/api/imports", { source: parsed.source, owner: data.get("owner"), name: data.get("name"),
      branch: data.get("branch"), credentialId: data.get("credentialId"), history: data.has("history") });
  }
  function act(job: Report, operation: JobAction) {
    void send(job.id, "/api/imports/" + job.id + "/" + operation,
      { version: job.version, ...(operation === "confirm" ? { digest: job.snapshot?.digest } : {}) });
  }

  return <>
    <p className="text-sm leading-6 text-muted-foreground">{t("intro")}</p>
    {!initial.enabled ? <p role="alert" className="panel p-4 text-sm">{t("disabled")}</p> :
    <form className="panel grid min-w-0 gap-4 p-4 text-xs sm:p-6" method="post" onSubmit={submit}>
      <label className="grid min-w-0 gap-2">{t("source")}
        <input required type="url" className={field} value={source} autoComplete="off" maxLength={1024}
          placeholder="https://github.com/acme/demo" onChange={e => {
            const next = e.target.value.trim();
            if (!parsed || !sameInstance(parsed, parseSource(next, availableInstances))) setCredentialId("");
            setSource(next);
          }} /></label>
      {source && !parsed && <p className="text-destructive">{t("url_help")}</p>}
      {parsed && <p className="text-muted-foreground"><span className="text-primary">{t("provider_" + parsed.provider)}</span>
        {parsed.provider !== "github" && parsed.provider !== "gitlab" && <> · {parsed.instance}</>}</p>}
      <Select name="credentialId" label={t("credential")} value={credentialId} onChange={setCredentialId}
        options={[{ value: "", label: t("anonymous") }, ...matching.map(c => ({ value: c.id, label: c.label }))]} />
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Select name="owner" label={t("owner")} value={owner} onChange={setOwner}
          options={initial.owners.map(value => ({ value, label: value }))} />
        <label className="grid min-w-0 gap-2">{t("name")}<input name="name" className={field} required maxLength={80}
          value={name ?? parsed?.name ?? ""} onChange={e => setName(e.target.value)} /></label>
      </div>
      <label className="grid min-w-0 gap-2">{t("branch")}<input name="branch" className={field} maxLength={240} placeholder={t("automatic")} /></label>
      <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" name="history" />{t("history")}</label>
      <p className="leading-5 text-muted-foreground">{t("history_help")}</p>
      <div><Button type="submit" disabled={!parsed || pendingForm}>{t("preview")}</Button></div>
    </form>}
    <details className="panel min-w-0 p-4">
      <summary className="cursor-pointer text-sm text-primary">{t("credentials")}</summary>
      <div className="mt-4 grid min-w-0 gap-4">
        <CredentialManager initial={{ ...initial, instances: availableInstances, credentials }} onChange={rows => {
          setCredentials(rows);
          setAvailableInstances(instances(rows));
          if (!rows.some(row => row.id === credentialId)) setCredentialId("");
        }} />
        <Link className="terminal-link text-xs" href="/account/credentials">{t("open_credentials")}</Link>
      </div>
    </details>
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    {syncError && activeIds && <p role="alert" className="text-sm text-destructive">{t("sync_error")}</p>}
    <h2 className="text-lg font-semibold">{t("recent")}</h2>
    {!rows.length && <p className="text-sm text-muted-foreground">{t("no_jobs")}</p>}
    {rows.map(job => {
      const repo = job.owner + "/" + job.name;
      const snap = job.snapshot;
      return <article key={job.id} className="panel grid min-w-0 gap-3 p-4 text-xs leading-5 [overflow-wrap:anywhere] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">{repo}</h3>
          <strong role="status" className={job.error ? "text-destructive" : "text-primary"}>{t("stage_" + job.state)}</strong>
        </div>
        <p className="text-muted-foreground">{job.source}</p>
        {snap && <div className="grid gap-1">
          {job.checkedAt && <p>{t("snapshot_at")} · <DisplayTime value={new Date(job.checkedAt).toISOString()} /></p>}
          <p>{t("default_branch", { branch: snap.branch })}</p>
          <p>{t("refs", { branches: snap.branches, tags: snap.tags, notes: snap.notes, objects: snap.objects, bytes: snap.bytes })}</p>
          <p>{t("large", { count: snap.lfsCount, bytes: snap.lfsBytes })}</p>
          {!!snap.submodules && <p>{t("modules", { count: snap.submodules })}</p>}
          <p className="break-all text-muted-foreground">SHA-256 · {snap.digest}</p>
        </div>}
        {job.state === "ready" && <p>{t("private")} {job.owner !== initial.owners[0] && t("org", { role: t("role_" + job.orgRole) })}</p>}
        {job.error && <p role="alert" className="text-destructive">{t("error_" + job.error)}</p>}
        {job.history && <p>{t("counts", { added: job.imported, repeated: job.skipped, excluded: job.excluded, mapped: job.mappings, pages: job.pages || 0 })}</p>}
        {job.repoId && !job.gitVerified && <p>{t("retained", { id: job.repoId })}</p>}
        {job.gitVerified && <div className="grid gap-2"><p>{t("verified")}</p>
          <Link href={"/repos/" + repo} className="terminal-link">{t("open_repo")}</Link><code>og repo clone {repo}</code></div>}
        <div className="flex flex-wrap gap-3">
          {job.state === "ready" && <Button disabled={pendingJobs.has(job.id) || !initial.enabled} onClick={() => act(job, "confirm")}>{t("confirm")}</Button>}
          {["failed","unknown"].includes(job.state) && <Button disabled={pendingJobs.has(job.id) || !initial.enabled} onClick={() => act(job, "retry")}>{t(job.state === "unknown" ? "verify" : "retry")}</Button>}
          {(job.state === "ready" || running(job)) && <Button variant="outline" disabled={pendingJobs.has(job.id)} onClick={() => act(job, "cancel")}>{t("cancel")}</Button>}
        </div>
      </article>;
    })}
  </>;
}
