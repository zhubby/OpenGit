/**
 * [INPUT]: 本人任务报告、导入服务可用性和目标组织标记。
 * [OUTPUT]: 按任务版本确认、取消或核验，失败后回读进度并拦截迟到的轮询和重复提交。
 * [POS]: 导入页逐任务轮询；表单与任务按钮复用写入锁，响应丢失后重试相同操作沿用原幂等键。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import { RequestFailure } from "@/components/ui/request-failure";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import type { JobAction, Report } from "@/lib/imports/jobs";
import { repositoryHref } from "@/lib/resource-routes";

export function useImportWrite() {
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  async function send(path: string, data: object) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    try {
      const fingerprint = JSON.stringify([path, data]);
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
      const { job } = await browserWrite<{ job: Report }>(path, "POST", data, attempt.current.key);
      attempt.current = null;
      return job;
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return { pending, send };
}

type TaskProps = { job: Report; enabled: boolean; organization: boolean; onUpdate: (job: Report) => void };
export function ImportTask({ job, enabled, organization, onUpdate }: TaskProps) {
  const t = useTranslations("imports");
  const { pending, send } = useImportWrite();
  const [error, setError] = useState<WriteFailure>();
  const [syncError, setSyncError] = useState<WriteFailure>();
  const deadline = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const url = "/api/imports/" + job.id;
  const active = !["done", "failed", "unknown", "conflict", "cancelled"].includes(job.state);
  const ready = job.state === "ready";
  const snapshot = job.snapshot;

  const blocked = pending || !!refresh || !!syncError;
  const denied = [error, syncError].find(problem => problem?.kind === "forbidden");

  // 同一任务只保留一次在途查询。等待确认的快照也需感知过期或其他页面的操作。
  useEffect(() => {
    if (pending || denied || (!active && !refresh)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (controller.signal.aborted) return;
      const remaining = deadline.current - Date.now();
      if (remaining > 0) { timer = setTimeout(poll, Math.min(remaining, 2_000_000_000)); return; }
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw await readFailure(response);
        const { data } = await response.json() as { data: { job: Report } };
        if (controller.signal.aborted) return;
        if (data.job.id !== job.id || data.job.version < job.version) throw new Error();
        setSyncError(undefined);
        if (data.job.version > job.version) setError(undefined);
        onUpdate(data.job);
        if (refresh) setRefresh(0);
        else timer = setTimeout(poll, ready ? 15_000 : 1500);
      } catch (cause) {
        if (!controller.signal.aborted) {
          const failure = asFailure(cause);
          deadline.current = failure.retryAt ?? 0;
          setSyncError(failure);
          if (failure.retryable) timer = setTimeout(poll, 5000);
        }
      }
    }
    timer = setTimeout(poll, refresh ? 0 : ready ? 15_000 : 800);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, active, ready, refresh, onUpdate, denied, pending, job.id, job.version]);

  async function act(operation: JobAction) {
    if (blocked || denied || deadline.current > Date.now()) return;
    setError(undefined);
    try {
      const data = operation === "confirm" ? { version: job.version, digest: snapshot?.digest } : { version: job.version };
      const next = await send(url + "/" + operation, data);
      if (!next) return;
      setSyncError(undefined);
      onUpdate(next);
    } catch (cause) {
      const problem = asFailure(cause);
      deadline.current = problem.retryAt ?? 0;
      setError(problem);
      setRefresh(value => value + 1);
    }
  }

  if (denied) return <RequestFailure failure={denied} />;
  return <article aria-label={job.owner + "/" + job.name} className="panel min-w-0 text-xs leading-5 [overflow-wrap:anywhere]">
    <div className="panel-heading">
      <h3 className="min-w-0 text-sm font-semibold">{job.owner}/{job.name}</h3>
      <strong role="status" className={job.error ? "text-destructive" : "text-primary"}>{t("stage_" + job.state)}</strong>
    </div>
    <div className="grid min-w-0 gap-3 p-4 sm:p-5">
      <p className="text-muted-foreground">{job.source}</p>
      {snapshot && <div className="grid min-w-0 gap-1 border-y border-border py-3">
        {job.checkedAt && <p>{t("snapshot_at")} · <DisplayTime value={new Date(job.checkedAt).toISOString()} /></p>}
        <p>{t("default_branch", { branch: snapshot.branch })}</p>
        <p>{t("refs", { branches: snapshot.branches, tags: snapshot.tags, notes: snapshot.notes, objects: snapshot.objects, bytes: snapshot.bytes })}</p>
        <p>{t("large", { count: snapshot.lfsCount, bytes: snapshot.lfsBytes })}</p>
        {snapshot.submodules > 0 && <p>{t("modules", { count: snapshot.submodules })}</p>}
        <p className="break-all font-mono text-muted-foreground">SHA-256 · {snapshot.digest}</p>
      </div>}
      {ready && <p>{t("private")} {organization && t("org", { role: t("role_" + job.orgRole) })}</p>}
      {job.history && <p>{t("counts", { added: job.imported, repeated: job.skipped, excluded: job.excluded, mapped: job.mappings, pages: job.pages ?? 0 })}</p>}
      {job.repoId && !job.gitVerified && <p>{t("retained", { id: job.repoId })}</p>}
      {job.gitVerified && <p>{t("verified")} <Link prefetch={false} className="terminal-link" href={repositoryHref(job.owner, job.name)}>{t("open_repo")}</Link></p>}
      {job.error && <p className="text-destructive">{t("error_" + job.error)}</p>}
      {syncError && <RequestFailure failure={syncError} message={t("sync_error")} onRetry={() => setRefresh(value => value + 1)} />}
      {error && <RequestFailure failure={error} message={t("request_" + error.kind)} />}
      {!!refresh && !syncError && <p role="status">{t("readback")}</p>}
      {(active || job.state === "failed" || job.state === "unknown") && <div className="flex flex-wrap gap-2">
        {ready && <Button disabled={blocked || !enabled || !snapshot} onClick={() => void act("confirm")}>{t("confirm")}</Button>}
        {(job.state === "failed" || job.state === "unknown") && <Button disabled={blocked || !enabled} onClick={() => void act("retry")}>
          {t(job.state === "unknown" ? "verify" : "retry")}
        </Button>}
        {active && <Button variant="outline" disabled={blocked} onClick={() => void act("cancel")}>{t("cancel")}</Button>}
      </div>}
    </div>
  </article>;
}
