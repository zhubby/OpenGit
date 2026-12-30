/**
 * [INPUT]: 仓库路径及初始合并队列。
 * [OUTPUT]: 队列条目、分页、取消和重试操作，操作结果从 API 重新读取。
 * [POS]: MR 列表中的队列管理面板。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
type Entry = { number: string; method: string; head: string; created: string; state: string; failures: string; reason: string; retryAt: string };
export function MergeQueuePanel({ repo, initial }: { repo: string; initial: Entry[] }) {
  const [entries, setEntries] = useState(initial); const [busy, setBusy] = useState(""); const [error, setError] = useState("");
  async function load() { const response = await fetch(`/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}/pulls/queue?limit=50`, { cache: "no-store" }); if (!response.ok) throw new Error(); setEntries((await response.json()).data.entries); }
  async function action(number: string, action: "cancel" | "retry") { setBusy(`${action}:${number}`); setError(""); try { const csrf = await fetch("/api/auth/csrf", { cache: "no-store" }); const token = (await csrf.json()).data?.token; const response = await fetch(`/api/repos/${repo.split("/").map(encodeURIComponent).join("/")}/pulls/queue`, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": token }, body: JSON.stringify({ number, action }) }); if (!response.ok) throw new Error(); await load(); } catch { setError("Unable to update the merge queue."); } finally { setBusy(""); } }
  return <section className="panel" aria-label="Merge queue"><div className="panel-heading"><h2 className="section-label">Merge queue</h2><Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void load()}>Refresh</Button></div>{error && <p role="alert" className="border-b border-destructive p-3 text-xs text-destructive">{error}</p>}{entries.length ? <div className="divide-y divide-border">{entries.map(entry => <article key={entry.number} className="grid gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"><div><p className="font-semibold">!{entry.number} · {entry.method} · {entry.state}</p><p className="mt-1 break-all font-mono text-xs text-muted-foreground">{entry.head}</p>{entry.reason && <p className="mt-1 text-xs text-[var(--amber)]">{entry.reason}</p>}</div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void action(entry.number, "retry")}>Retry</Button><Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void action(entry.number, "cancel")}>Cancel</Button></div></article>)}</div> : <p className="p-5 text-sm text-muted-foreground">No queued merge requests.</p>}</section>;
}
