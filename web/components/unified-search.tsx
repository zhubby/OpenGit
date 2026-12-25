/**
 * [INPUT]: 统一搜索条件、可见仓库和保存查询操作。
 * [OUTPUT]: 资源结果、代码结果、分页和保存查询管理。
 * [POS]: P2 搜索页面客户端交互。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { FormEvent, useEffect, useRef, useState } from "react";
import { AlertCircle, BookOpen, CircleDot, FileCode2, GitMerge, LoaderCircle, Package, Search, Trash2 } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { Button } from "@/components/ui/button";

type Resource = { kind: string; repo: string; title: string; summary: string; href: string; path?: string; line?: string; snippet?: string; number?: string; oid?: string; score?: number };
type Hit = { repo: string; path: string; line: string; snippet: string; oid: string };
type Saved = { name: string; version: string; resources?: { query: string; kinds: string[]; repos: string[]; revision: string; path: string } };
type ResponseBody = { data?: { results?: Resource[]; hits?: Hit[]; next?: string; cursor?: string; truncated?: boolean; partial?: boolean; incomplete?: boolean }; error?: { message?: string } };
const kinds = ["repository", "code", "issue", "merge_request", "release", "wiki", "snippet"] as const;

function iconFor(kind: string) { return kind === "issue" ? CircleDot : kind === "merge_request" ? GitMerge : kind === "release" ? Package : kind === "wiki" || kind === "snippet" ? BookOpen : FileCode2; }
function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query || query.includes(" ") || query.includes('"') || query.startsWith("-")) return <>{text}</>;
  const pieces = text.split(new RegExp(`(${escapeRegExp(query)})`, "ig"));
  return <>{pieces.map((piece, index) => piece.toLowerCase() === query.toLowerCase() ? <mark key={index}>{piece}</mark> : <span key={index}>{piece}</span>)}</>;
}
function codeHref(hit: Hit, revision: string) { const [owner, repo] = hit.repo.split("/", 2); const path = hit.path.split("/").map(encodeURIComponent).join("/"); return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree/${path}${revision ? `?ref=${encodeURIComponent(revision)}` : ""}#L${hit.line}`; }

export function UnifiedSearch({ repos, initialQuery = "", initialKinds = [], initialRepo = "", initialRevision = "", initialPath = "" }: { repos: Repo[]; initialQuery?: string; initialKinds?: string[]; initialRepo?: string; initialRevision?: string; initialPath?: string }) {
  const t = useTranslations("search");
  const [query, setQuery] = useState(initialQuery); const [selectedRepo, setSelectedRepo] = useState(initialRepo); const [revision, setRevision] = useState(initialRevision); const [path, setPath] = useState(initialPath); const [selectedKinds, setSelectedKinds] = useState<string[]>(initialKinds);
  const [resources, setResources] = useState<Resource[]>([]); const [hits, setHits] = useState<Hit[]>([]); const [cursor, setCursor] = useState(""); const [next, setNext] = useState("0"); const [truncated, setTruncated] = useState(false); const [partial, setPartial] = useState(false); const [searched, setSearched] = useState(false); const [pending, setPending] = useState(false); const [error, setError] = useState("");
  const [saved, setSaved] = useState<Saved[]>([]); const [saveName, setSaveName] = useState(""); const [saveMessage, setSaveMessage] = useState(""); const request = useRef<AbortController | null>(null); const sequence = useRef(0);
  const resourceMode = selectedKinds.length > 0;
  async function loadSaved() { try { const response = await fetch("/api/search/saved", { cache: "no-store" }); if (response.ok) setSaved(((await response.json() as { data?: { searches?: Saved[] } }).data?.searches ?? []).filter(item => item.resources)); } catch { /* optional */ } }
  useEffect(() => { void loadSaved(); }, []);
  async function run(reset: boolean) {
    const term = query.trim(); if (!term) { setError(t("query_required")); setSearched(true); return; }
    const current = ++sequence.current; request.current?.abort(); const controller = new AbortController(); request.current = controller; setPending(true); setError("");
    const params = new URLSearchParams({ query: term, limit: "50", ...(reset ? {} : cursor ? { cursor } : { after: next }) }); if (selectedRepo) params.set("repo", selectedRepo); if (revision) params.set("revision", revision); if (path) params.set("path", path); if (resourceMode) selectedKinds.forEach(kind => params.append("kind", kind));
    try { const response = await fetch(`/api/search?${params}`, { cache: "no-store", signal: controller.signal }); const body = await response.json() as ResponseBody; if (!response.ok || !body.data) throw new Error(body.error?.message ?? t("search_failed")); if (current !== sequence.current) return; if (resourceMode) setResources(old => reset ? (body.data?.results ?? []) : [...old, ...(body.data?.results ?? [])]); else setHits(old => reset ? (body.data?.hits ?? []) : [...old, ...(body.data?.hits ?? [])]); setNext(body.data.next ?? "0"); setCursor(body.data.cursor ?? ""); setTruncated(Boolean(body.data.truncated)); setPartial(Boolean(body.data.partial ?? body.data.incomplete)); setSearched(true); } catch (cause) { if (cause instanceof DOMException && cause.name === "AbortError") return; if (current === sequence.current) { setError(cause instanceof Error ? cause.message : t("search_failed")); setSearched(true); } } finally { if (current === sequence.current) setPending(false); }
  }
  useEffect(() => { if (initialQuery.trim()) void run(true); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function submit(event: FormEvent) { event.preventDefault(); const params = new URLSearchParams(); if (query.trim()) params.set("q", query.trim()); if (selectedRepo) params.set("repo", selectedRepo); if (revision) params.set("revision", revision); if (path) params.set("path", path); selectedKinds.forEach(kind => params.append("kind", kind)); window.history.replaceState(null, "", `/search?${params}`); void run(true); }
  function toggle(kind: string) { setSelectedKinds(old => old.includes(kind) ? old.filter(value => value !== kind) : [...old, kind]); }
  async function mutation(pathname: string, method: "POST" | "DELETE", body?: unknown) {
    const csrf = await fetch("/api/auth/csrf", { cache: "no-store" }); const proof = await csrf.json() as { data?: { token?: string } }; if (!csrf.ok || !proof.data?.token) throw new Error(t("save_failed"));
    return fetch(pathname, { method, headers: { "content-type": "application/json", "x-csrf-token": proof.data.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  async function save() { if (!saveName.trim() || !query.trim()) return; try { const response = await mutation("/api/search/saved", "POST", { name: saveName.trim(), resources: { query: query.trim(), kinds: selectedKinds, repos: selectedRepo ? [selectedRepo] : [], revision, path } }); const body = await response.json() as ResponseBody; setSaveMessage(response.ok ? t("saved_success") : body.error?.message ?? t("save_failed")); if (response.ok) { setSaveName(""); await loadSaved(); } } catch (cause) { setSaveMessage(cause instanceof Error ? cause.message : t("save_failed")); } }
  async function remove(name: string) { try { await mutation(`/api/search/saved/${encodeURIComponent(name)}`, "DELETE"); await loadSaved(); } catch { /* keep the existing list on failure */ } }
  function restore(item: Saved) { if (!item.resources) return; setQuery(item.resources.query); setSelectedKinds(item.resources.kinds); setSelectedRepo(item.resources.repos[0] ?? ""); setRevision(item.resources.revision); setPath(item.resources.path); window.setTimeout(() => void run(true), 0); }
  return <div className="space-y-5">
    <form onSubmit={submit} className="panel space-y-4 p-4 sm:p-5" aria-label={t("form_label")}>
      <label className="flex h-11 items-center gap-3 border border-border bg-background px-3"><Search size={17} className="text-primary" aria-hidden /><input autoFocus type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t("query_placeholder")} aria-label={t("query_label")} className="min-w-0 flex-1 bg-transparent text-sm focus:outline-none" /><Button type="submit" disabled={pending || !query.trim()}>{pending ? <LoaderCircle className="animate-spin" aria-hidden /> : <Search aria-hidden />}{t("search_action")}</Button></label>
      <p className="text-xs text-muted-foreground">{t("syntax_help")}</p>
      <details><summary className="cursor-pointer text-xs text-muted-foreground">{t("filters")}</summary><div className="mt-3 grid gap-3 sm:grid-cols-3"><label className="grid gap-1 text-xs text-muted-foreground">{t("repository_filter")}<select value={selectedRepo} onChange={event => setSelectedRepo(event.target.value)} aria-label={t("repository_filter")} className="h-10 border border-border bg-background px-3 text-sm"><option value="">{t("all_repositories")}</option>{repos.map(repo => <option key={`${repo.owner}/${repo.name}`} value={`${repo.owner}/${repo.name}`}>{repo.owner}/{repo.name}</option>)}</select></label><label className="grid gap-1 text-xs text-muted-foreground">{t("revision_filter")}<input value={revision} onChange={event => setRevision(event.target.value)} aria-label={t("revision_filter")} placeholder={t("revision_placeholder")} className="h-10 border border-border bg-background px-3 text-sm" /></label><label className="grid gap-1 text-xs text-muted-foreground">{t("path_filter")}<input value={path} onChange={event => setPath(event.target.value)} aria-label={t("path_filter")} placeholder={t("path_placeholder")} className="h-10 border border-border bg-background px-3 text-sm" /></label></div><fieldset className="mt-3 flex flex-wrap gap-2"><legend className="sr-only">{t("resource_types")}</legend>{kinds.map(kind => <label key={kind} className="inline-flex items-center gap-1.5 border border-border px-2 py-1 text-xs"><input type="checkbox" checked={selectedKinds.includes(kind)} onChange={() => toggle(kind)} />{t(`kind_${kind}`)}</label>)}</fieldset></details>
      <div className="flex gap-2 border-t border-border pt-3"><input value={saveName} onChange={event => setSaveName(event.target.value)} placeholder={t("save_name_placeholder")} aria-label={t("save_name_label")} className="h-9 min-w-0 flex-1 border border-border bg-background px-3 text-sm" /><Button type="button" variant="outline" onClick={() => void save()} disabled={!saveName.trim() || !query.trim()}>{t("save_search")}</Button>{saveMessage && <span role="status" className="self-center text-xs text-primary">{saveMessage}</span>}</div>
    </form>
    {saved.length > 0 && <section className="panel p-4" aria-label={t("saved_searches")}><h2 className="mb-3 text-sm font-semibold">{t("saved_searches")}</h2>{saved.map(item => <div key={item.name} className="flex items-center gap-2 border-b border-border py-2 last:border-0"><button type="button" className="min-w-0 flex-1 text-left text-sm text-primary hover:underline" onClick={() => restore(item)}>{item.name}<small className="ml-2 text-muted-foreground">{item.resources?.query}</small></button><button type="button" aria-label={t("delete_saved", { name: item.name })} onClick={() => void remove(item.name)}><Trash2 size={15} aria-hidden /></button></div>)}</section>}
    {error && <div role="alert" className="panel flex gap-3 border-red-500/50 p-4 text-sm"><AlertCircle size={18} className="text-red-400" aria-hidden />{error}</div>}
    {searched && !error && <div role="status" className="text-xs text-muted-foreground">{t("result_count", { count: resourceMode ? resources.length : hits.length })}{partial || truncated ? ` · ${partial ? t("incomplete") : t("page_limit")}` : ""}</div>}
    {resourceMode && resources.length > 0 && <section className="panel" aria-label={t("results_label")}>{resources.map((item, index) => { const Icon = iconFor(item.kind); return <article key={`${item.kind}:${item.repo}:${item.number ?? item.oid ?? index}`} className="flex gap-3 border-b border-border p-4 last:border-0"><Icon size={16} className="mt-1 shrink-0 text-primary" aria-hidden /><div className="min-w-0"><Link href={item.href || "/repos"} className="text-sm text-primary hover:underline">{item.title || item.repo}</Link><p className="text-xs text-muted-foreground">{item.kind} · {item.repo}{item.score === undefined ? "" : ` · ${item.score.toFixed(1)}`}</p><p className="mt-2 text-sm text-muted-foreground">{item.summary || item.snippet}</p></div></article>; })}{truncated && <div className="p-4 text-center"><Button variant="outline" onClick={() => void run(false)} disabled={pending}>{t("load_more")}</Button></div>}</section>}
    {!resourceMode && hits.length > 0 && <section className="panel" aria-label={t("results_label")}>{hits.map((hit, index) => <article key={`${hit.repo}:${hit.path}:${hit.line}:${index}`} className="border-b border-border p-4 last:border-0"><Link href={codeHref(hit, revision)} className="text-sm text-primary hover:underline">{hit.repo}/{hit.path}</Link><span className="ml-3 text-xs text-muted-foreground">{t("line", { line: hit.line })}</span><pre className="mt-3 overflow-x-auto border border-border bg-background/60 p-3 text-xs text-muted-foreground"><code><Highlight text={hit.snippet} query={query.trim()} /></code></pre></article>)}{truncated && <div className="p-4 text-center"><Button variant="outline" onClick={() => void run(false)} disabled={pending}>{t("load_more")}</Button></div>}</section>}
    {searched && !error && !resources.length && !hits.length && <div className="panel p-10 text-center text-sm text-muted-foreground">{t("no_results")}</div>}
  </div>;
}
