/**
 * [INPUT]: 管理员可见的索引、监控与本人平台任务快照、演示模式标志。
 * [OUTPUT]: 双语运维操作列表、最近维护结果和任务状态，所有写入通过弹窗发起。
 * [POS]: 运维控制台，手动刷新与操作完成后均重新读取已授权的快照。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { Archive, Database, KeyRound, ListChecks, RefreshCw, Wrench } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { OperationsSnapshot, OperationTask, Report } from "@/lib/admin/operations";
import { adminCount, adminEventTime } from "./format";
import { AdminNavigation } from "./navigation";
import { OperationDialog, type Operation } from "./operation-dialog";

const tools = [
  { kind: "index", Icon: Database },
  { kind: "backup", Icon: Archive },
  { kind: "maintenance", Icon: Wrench },
  { kind: "token", Icon: KeyRound },
] as const;

function MaintenanceResult({ label, report }: { label: string; report: Report | null }) {
  const t = useTranslations("admin.ops");
  const locale = useLocale();
  return <div className="flex flex-wrap gap-x-2 text-xs leading-5 text-muted-foreground">
    <dt>{label}</dt>
    <dd className={report && report.failed !== "0" ? "text-destructive" : ""}>
      {report ? t("report", {
        completed: adminCount(report.completed, locale), failed: adminCount(report.failed, locale),
        skipped: adminCount(report.skipped, locale),
      }) : t("noReport")}
    </dd>
    {report && <dd>{adminEventTime(report.finished, locale)}</dd>}
  </div>;
}

function TaskRow({ task, open, disabled }: { task: OperationTask; open: (value: Operation) => void; disabled: boolean }) {
  const t = useTranslations("admin.ops");
  const locale = useLocale();
  const kind = task.kind === "repository.import" ? "import" : task.kind === "search.index" ? "index"
    : task.kind === "maintenance.gc" ? "gc" : "other";
  const state = ["queued", "running", "failed", "cancelled", "succeeded"].includes(task.state) ? task.state : "unknown";
  const action = state === "failed" || state === "cancelled" ? "retryTask"
    : state === "running" || state === "queued" ? "cancelTask" : null;
  const color = state === "failed" ? "text-destructive" : state === "running" || state === "succeeded"
    ? "text-primary" : "text-muted-foreground";
  return <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2 text-xs sm:px-5 md:grid-cols-[minmax(0,1fr)_7rem_7rem_13rem_7rem]">
    <div className="min-w-0">
      <span className="text-sm font-semibold">{t("taskKind." + kind)}</span>
      <p className="break-all font-mono text-muted-foreground">{task.id}</p>
    </div>
    <span className={`flex items-center gap-1.5 ${color}`}><span className="size-1.5 bg-current" aria-hidden />{t("state." + state)}</span>
    <span className="text-muted-foreground">{t("attempts", { count: Number(task.attempts) })}</span>
    <span className="col-start-1 text-muted-foreground md:col-start-auto">{adminEventTime(task.updated, locale)}</span>
    {action && <button type="button" className="col-start-2 row-span-2 row-start-2 min-h-9 justify-self-end px-1 text-primary hover:underline disabled:opacity-50 md:col-auto md:row-auto"
      aria-haspopup="dialog" disabled={disabled} onClick={() => open({ kind: action, task })}>{t(action + ".button")}</button>}
  </li>;
}

export function AdminOperationsView({ initial, demo }: { initial: OperationsSnapshot; demo: boolean }) {
  const t = useTranslations("admin.ops");
  const admin = useTranslations("admin");
  const [snapshot, setSnapshot] = useState(initial);
  const [active, setActive] = useState<Operation | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const { index, monitoring, tasks: { tasks } } = snapshot;
  const ready = index.indexes.filter(row => row.state === "ready").length;

  async function refresh() {
    if (refreshing || demo) return;
    setRefreshing(true);
    setRefreshError(false);
    try {
      const response = await fetch("/api/admin/operations", { cache: "no-store", redirect: "error" });
      if (response.status === 401 || response.status === 403) return window.location.reload();
      if (!response.ok) throw new Error();
      const { data } = await response.json();
      if (!data?.monitoring || !Array.isArray(data.index?.indexes) || !Array.isArray(data.tasks?.tasks)) throw new Error();
      setSnapshot(data);
    } catch { setRefreshError(true); }
    finally { setRefreshing(false); }
  }

  return <>
    <AdminNavigation active="operations" />
    <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h1 className="font-pixel text-2xl font-semibold">{admin("operations")}</h1>
      {demo ? <span className="text-xs text-[var(--amber)]">{t("preview")}</span>
        : <Button size="sm" variant="outline" disabled={refreshing} onClick={() => void refresh()}>
          <RefreshCw aria-hidden />{refreshing ? t("refreshing") : admin("refresh")}
        </Button>}
    </header>
    {refreshError && <p role="alert" className="mb-3 text-sm text-destructive">{t("refreshError")}</p>}
    <section className="panel divide-y divide-border" aria-label={t("tools")} aria-busy={refreshing}>
      {tools.map(({ kind, Icon }) => <div key={kind}
        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 p-4 sm:px-5 md:grid-cols-[12rem_minmax(0,1fr)_auto]">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Icon size={17} className="shrink-0 text-primary" aria-hidden />{t(kind + ".title")}
        </h2>
        <div className="col-span-full row-start-2 text-xs leading-5 text-muted-foreground md:col-span-1 md:row-auto">
          {kind === "index" ? <p>{t(index.truncated ? "index.partial" : "index.summary", { count: index.indexes.length, ready })}</p>
            : kind === "maintenance" ? <>
              {monitoring.running && <p className="text-primary">{t("maintenance.running")}</p>}
              <dl>
                <MaintenanceResult label={t("maintenance.lastVerify")} report={monitoring.lastVerify} />
                <MaintenanceResult label={t("maintenance.lastGc")} report={monitoring.lastGc} />
              </dl>
            </> : <p>{t(kind + ".summary")}</p>}
        </div>
        <Button variant="outline" size="sm" className="min-w-24 justify-self-end md:min-w-36" aria-haspopup="dialog"
          disabled={refreshing || (kind === "maintenance" && monitoring.running)}
          onClick={() => setActive({ kind })}>{t(kind + ".button")}</Button>
      </div>)}
    </section>
    <section className="panel mt-5" aria-labelledby="platform-tasks" aria-busy={refreshing}>
      <header className="panel-heading">
        <h2 id="platform-tasks" className="section-label"><ListChecks aria-hidden />{t("tasks")}</h2>
        <p className="text-xs text-muted-foreground">{t("taskScope")}</p>
      </header>
      {tasks.length ? <ul className="divide-y divide-border">
        {tasks.map(task => <TaskRow key={task.id} task={task} open={setActive} disabled={refreshing} />)}
      </ul> : <p className="p-5 text-center text-sm text-muted-foreground">{t("empty")}</p>}
    </section>
    {active && <OperationDialog action={active} demo={demo} onClose={() => setActive(null)} onSaved={() => void refresh()} />}
  </>;
}
