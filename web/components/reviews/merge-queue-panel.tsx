/**
 * [INPUT]: 仓库、首屏合并队列和 Core 声明的维护能力。
 * [OUTPUT]: 双语显示合并方式和失败原因，按服务端游标续读队列，重试或取消后回读队列和 MR，失败时禁止自动重放。
 * [POS]: MR 列表中的队列管理面板。解除退避不表示合并完成。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { mergeFetch } from "@/lib/reviews-live/browser";
import { repositoryPath } from "@/lib/resource-routes";

type Entry = { number: string; method: string; head: string; created: string; state: string; failures: string; reason: string; retryAt: string };
export type QueuePage = { data: { entries: Entry[] }; meta: { next: string | null; canManage: boolean } };
type Command = { number: string; action: "retry" | "cancel" };

export function MergeQueuePanel({ repo, initial }: { repo: string; initial: QueuePage }) {
  const t = useTranslations("reviews");
  const [page, setPage] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<WriteFailure>();
  const [position, setPosition] = useState("");
  const [result, setResult] = useState<{ number: string; state: string }>();
  const lock = useRef(false);
  const checking = useRef<{ number: string; uncertain?: WriteFailure } | undefined>(undefined);
  const { waiting } = useRetrySeconds(failure?.retryAt);
  const api = `/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}/pulls`;
  const url = api + "/queue";
  const path = repositoryPath(repo) + "/pulls/";
  const { data: { entries }, meta: { next, canManage } } = page;

  async function load(after = "", command?: Command) {
    if (lock.current || (failure?.retryAt ?? 0) > Date.now()) return;
    lock.current = true;
    setBusy(true);
    setPosition(after);
    setFailure(undefined);
    setResult(undefined);
    try {
      if (command) {
        try {
          await browserWrite<void>(url, "POST", command);
          checking.current = { number: command.number };
        }
        catch (cause) {
          const problem = asFailure(cause);
          if (!problem.uncertain) throw problem;
          checking.current = { number: command.number, uncertain: problem };
          if (problem.retryAt) throw problem;
        }
      }
      const params = new URLSearchParams({ limit: "50", ...(after ? { after } : {}) });
      const response = await fetch(url + "?" + params, { cache: "no-store" });
      if (!response.ok) throw await readFailure(response);
      const current = await response.json() as QueuePage;
      if (after) {
        const seen = new Set(entries.map(entry => entry.number));
        current.data.entries = [...entries, ...current.data.entries.filter(entry => !seen.has(entry.number))];
      }
      setPage(current);
      if (checking.current) {
        const { number, uncertain } = checking.current;
        const { item } = await mergeFetch<{ item: { state: string } }>(api + "/" + number);
        setResult({ number, state: item.state });
        setFailure(uncertain);
        checking.current = undefined;
      }
    } catch (cause) {
      const problem = asFailure(cause);
      if (problem.kind === "forbidden") {
        setPage({ data: { entries: [] }, meta: { next: null, canManage: false } });
        checking.current = undefined;
      }
      setFailure(problem);
    } finally { lock.current = false; setBusy(false); }
  }

  return <section className="panel min-w-0" aria-label={t("queue_title")} aria-busy={busy}>
    <div className="panel-heading flex-wrap gap-2">
      <h2 className="section-label">{t("queue_title")}</h2>
      <Button size="sm" variant="outline" disabled={busy || waiting || failure?.kind === "forbidden"} onClick={() => void load()}>{t("queue_reload")}</Button>
    </div>
    {busy && <p role="status" className="p-3 text-xs">{t("queue_progress")}</p>}
    {failure && <RequestFailure failure={failure} onRetry={busy ? undefined : () => void load(failure.resyncRequired ? "" : position)} />}
    {failure && failure.kind !== "forbidden" && !result && <p className="px-4 py-2 text-xs">{t("queue_readback")}</p>}
    {result && <p role="status" className="p-3 text-xs">
      <Link className="terminal-link" prefetch={false} href={path + result.number}>!{result.number}</Link>
      {" · "}{t(result.state === "merged" ? "MERGED" : result.state === "closed" ? "CLOSED" : "OPEN")}
      {!failure && " · " + t("queue_status")}
    </p>}
    {entries.length ? <div className="divide-y divide-border">{entries.map(entry => {
      const state = ["backoff", "queued", "retry_due"].includes(entry.state) ? entry.state : "other";
      const method = ["merge", "squash", "ff", "rebase"].includes(entry.method) ? entry.method : "other";
      const reason = ["linear_merge_impossible", "precondition", "capacity", "unavailable", "merge_failed"].includes(entry.reason)
        ? entry.reason : "merge_failed";
      return <article key={entry.number} className="grid min-w-0 gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div className="min-w-0">
          <p className="font-semibold"><Link prefetch={false} className="terminal-link" href={path + entry.number}>!{entry.number}</Link> · {t("method_" + method)} · {t("queue_" + state)}</p>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{entry.head}</p>
          {entry.reason && <p className="mt-1 break-all text-xs text-[var(--amber)]">{t("queue_reason_" + reason)} · {t("queue_retries", { count: entry.failures })}</p>}
          {state === "backoff" && <p className="text-xs">{t("queue_retry_at")} <DisplayTime value={new Date(Number(entry.retryAt) * 1000).toISOString()} /></p>}
        </div>
        {canManage && <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy || !!failure || state !== "backoff"} onClick={() => void load("", { number: entry.number, action: "retry" })}>{t("queue_retry")}</Button>
          <Button size="sm" variant="outline" disabled={busy || !!failure || state === "other"} onClick={() => void load("", { number: entry.number, action: "cancel" })}>{t("queue_cancel")}</Button>
        </div>}
      </article>;
    })}</div> : !failure && !busy && <p className="p-5 text-sm text-muted-foreground">{t("queue_none")}</p>}
    {next && <Button className="m-4" variant="outline" disabled={busy || !!failure} onClick={() => void load(next)}>{t("queue_more")}</Button>}
  </section>;
}
