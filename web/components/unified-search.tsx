/**
 * [INPUT]: 多仓统一搜索条件、可见仓库、保存查询与地址栏续读位置。
 * [OUTPUT]: 代码、资源和符号结果短链接，续页失败按原游标重试、游标失效后回到首页并丢弃迟到响应。
 * [POS]: 统一搜索页面客户端交互。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { repositoryHref } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { FormEvent, useEffect, useRef, useState } from "react";
import { BookOpen, Building2, CircleDot, FileCode2, GitMerge, LoaderCircle, Package, Search, Trash2, UserRound } from "lucide-react";
import type { SearchResource as Resource } from "@/lib/search/resources";
import type { SearchSymbol } from "@/lib/search/symbols";
import type { Repo } from "@/lib/fixtures";
import { asFailure, browserWrite, readFailure, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure } from "@/components/ui/request-failure";
import { Button } from "@/components/ui/button";

type Position = { cursor: string; after: string };
const start: Position = { cursor: "", after: "" };
type Hit = { repo: string; path: string; line: string; snippet: string; oid: string };
type Filters = {
  query: string; kinds: string[]; repos: string[]; saved: string; revision: string; path: string;
  name: string; language: string; symbolKind: string;
};
type Saved = { name: string; version: string; resources?: { query: string; kinds: string[]; repos: string[]; revision: string; path: string } };
type ResponseBody = { data?: { results?: Resource[]; hits?: Hit[]; symbols?: SearchSymbol[]; next?: string; cursor?: string; truncated?: boolean; partial?: boolean; incomplete?: boolean; indexLag?: boolean } };
const kinds = ["repository", "code", "organization", "user", "issue", "merge_request", "release", "wiki", "symbol"] as const;
export const globalSearchKinds = kinds.filter(kind => kind !== "symbol");

function iconFor(kind: string) { return kind === "issue" ? CircleDot : kind === "merge_request" ? GitMerge : kind === "release" ? Package : kind === "wiki" ? BookOpen : kind === "organization" ? Building2 : kind === "user" ? UserRound : FileCode2; }
function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query || query.includes(" ") || query.includes('"') || query.startsWith("-")) return <>{text}</>;
  const pieces = text.split(new RegExp(`(${escapeRegExp(query)})`, "ig"));
  return <>{pieces.map((piece, index) => piece.toLowerCase() === query.toLowerCase() ? <mark key={index}>{piece}</mark> : <span key={index}>{piece}</span>)}</>;
}
function codeHref(hit: Hit, revision: string) { const [owner, repo] = hit.repo.split("/", 2); const path = hit.path.split("/").map(encodeURIComponent).join("/"); return `${repositoryHref(owner, repo)}/tree/${path}${revision ? `?ref=${encodeURIComponent(revision)}` : ""}#L${hit.line}`; }

type Results = NonNullable<ResponseBody["data"]>;
const emptySymbolFilters = { name: "", language: "", symbolKind: "" };
const fieldClass = "h-10 w-full min-w-0 border border-border bg-background px-3 text-sm";

function searchParams(filters: Filters, queryKey: "q" | "query", compactDefaultKinds = queryKey === "q") {
  const params = new URLSearchParams();
  if (filters.query.trim()) params.set(queryKey, filters.query.trim());
  if (queryKey === "q" && filters.saved) params.set("saved", filters.saved);
  for (const repo of filters.repos) params.append("repo", repo);
  for (const key of ["revision", "path"] as const) if (filters[key]) params.set(key, filters[key]);
  const defaultGlobal = globalSearchKinds.length === filters.kinds.length && globalSearchKinds.every(kind => filters.kinds.includes(kind));
  if (!compactDefaultKinds || !defaultGlobal) for (const kind of filters.kinds) params.append("kind", kind);
  if (filters.kinds.includes("symbol")) {
    for (const key of ["name", "language", "symbolKind"] as const) if (filters[key].trim()) params.set(key, filters[key].trim());
  }
  return params;
}

function updateLocation(filters: Filters, position: Position) {
  const params = searchParams(filters, "q");
  if (position.cursor) params.set("cursor", position.cursor);
  else if (position.after) params.set("after", position.after);
  window.history.replaceState(null, "", `/search?${params}`);
}

function appendPage(previous: Results, data: Results): Results {
  return {
    ...data,
    hits: [...previous.hits ?? [], ...data.hits ?? []],
    results: [...previous.results ?? [], ...data.results ?? []],
    symbols: [...previous.symbols ?? [], ...data.symbols ?? []],
    partial: previous.partial || data.partial,
    incomplete: previous.incomplete || data.incomplete,
    indexLag: previous.indexLag || data.indexLag,
  };
}

export function UnifiedSearch({ repos, initial, position }: { repos: Repo[]; initial: Filters; position: Position }) {
  const t = useTranslations("search");
  const [filters, setFilters] = useState(initial);
  const [results, setResults] = useState<Results>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ failure: WriteFailure; from: Position; stale?: boolean }>();
  const [writing, setWriting] = useState(false);
  const [saveFailure, setSaveFailure] = useState<WriteFailure>();
  const [saved, setSaved] = useState<Saved[]>([]);
  const [saveName, setSaveName] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const request = useRef<AbortController | null>(null);

  const [resumed, setResumed] = useState(Boolean(position.cursor || position.after));
  const { query, repos: selected, revision, path } = filters;
  const symbolMode = filters.kinds.includes("symbol");
  const resourceMode = filters.kinds.length > 0 && !symbolMode;
  const globalMode = resourceMode && filters.kinds.includes("organization") && filters.kinds.includes("user");
  const canSearch = Boolean(query.trim() || (symbolMode && filters.name.trim()));
  const count = (symbolMode ? results?.symbols : resourceMode ? results?.results : results?.hits)?.length ?? 0;

  function change(patch: Partial<Filters>) {
    request.current?.abort();
    setFilters({ ...filters, saved: "", ...patch });
    setResumed(false);
    setResults(undefined);
    setPending(false);
    setError(undefined);
    setSaveMessage("");
    setSaveFailure(undefined);
  }

  function toggle(kind: string) {
    const selected = filters.kinds.includes(kind);
    const resources = filters.kinds.filter(value => value !== "symbol" && value !== kind);
    const kinds = kind === "symbol" ? (selected ? [] : ["symbol"]) : (selected ? resources : [...resources, kind]);
    change({ kinds, ...emptySymbolFilters });
  }

  async function run(criteria: Filters, from = start, previous?: Results) {
    if ((error?.failure.retryAt ?? 0) > Date.now()) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(true);
    setError(undefined);
    if (!previous) setResults(undefined);
    // API 请求必须保留默认的全局资源类型。地址栏可以省略它们以保持可读。
    const params = searchParams(criteria, "query", false);
    params.set("limit", "50");
    if (from.cursor) params.set("cursor", from.cursor);
    else if (from.after) params.set("after", from.after);
    try {
      const response = criteria.saved
        ? await fetch(`/api/search/saved/${encodeURIComponent(criteria.saved)}/run`, {
          method: "POST", cache: "no-store", signal, headers: { "content-type": "application/json" },
          body: JSON.stringify({ cursor: from.cursor, limit: 50 }),
        })
        : await fetch(`/api/search?${params}`, { cache: "no-store", signal });
      if (!response.ok) throw await readFailure(response);
      const body = await response.json() as ResponseBody;
      if (!body.data || (body.data.truncated && (!body.data.cursor && !body.data.next ||
        (body.data.cursor ? body.data.cursor === from.cursor : body.data.next === from.after)))) throw new Error();
      if (!signal.aborted) {
        setResults(previous ? appendPage(previous, body.data) : body.data);
        // 仅在成功后记录本页的起始位置，末页也可直接刷新，不用依次重放前页。
        updateLocation(criteria, from);
      }
    } catch (cause) {
      if (signal.aborted) return;
      const failure = asFailure(cause);
      const stale = !!(from.cursor || from.after) && [400, 409].includes(failure.status);
      if (failure.kind === "forbidden") { setResults(undefined); setSaved([]); }
      if (stale) setResumed(true);
      setError({ failure, from, stale });
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  function more(page: Results) {
    const from = page.cursor ? { cursor: page.cursor, after: "" } : { cursor: "", after: page.next ?? "" };
    void run(filters, from, page);
  }

  async function loadSaved() {
    try {
      const response = await fetch("/api/search/saved", { cache: "no-store" });
      if (response.ok) {
        const body = await response.json() as { data?: { searches?: Saved[] } };
        setSaved((body.data?.searches ?? []).filter(item => item.resources));
      }
    } catch { /* 搜索仍可正常使用。 */ }
  }

  useEffect(() => {
    void loadSaved();
    if (initial.saved) {
      const controller = new AbortController();
      request.current = controller;
      setPending(true);
      // 刷新保存查询时按当前账号重新读取定义，地址栏中的旧筛选条件不能改变保存的范围。
      void fetch(`/api/search/saved/${encodeURIComponent(initial.saved)}`, { cache: "no-store", signal: controller.signal })
        .then(async response => {
          if (!response.ok) throw await readFailure(response);
          const body = await response.json() as { data?: { search?: Saved } };
          if (!response.ok || !body.data?.search?.resources) throw new Error();
          if (!controller.signal.aborted) restore(body.data.search, position);
        })
        .catch(cause => {
          if (!controller.signal.aborted) { setPending(false); setError({ failure: asFailure(cause), from: position }); }
        });
    } else if (initial.query.trim() || (initial.kinds.includes("symbol") && initial.name.trim())) void run(initial, position);
    return () => request.current?.abort();
    // 服务端根据初始参数重新挂载，编辑条件时不自动执行查询。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function search(criteria: Filters) {
    if ((error?.failure.retryAt ?? 0) > Date.now()) return;
    setResumed(false);
    updateLocation(criteria, start);
    void run(criteria);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canSearch) search(filters);
  }

  async function updateSaved(remove?: string) {
    if (writing || (!remove && (symbolMode || !saveName.trim() || !query.trim()))) return;
    setWriting(true);
    setSaveFailure(undefined);
    setSaveMessage("");
    try {
      if (remove) {
        await browserWrite(`/api/search/saved/${encodeURIComponent(remove)}`, "DELETE", undefined);
        if (filters.saved === remove) {
          const criteria = { ...filters, saved: "" };
          change(criteria);
          search(criteria);
        }
      } else {
        await browserWrite("/api/search/saved", "POST", {
          name: saveName.trim(), resources: { query: query.trim(), kinds: filters.kinds.length ? filters.kinds : ["code"], repos: selected, revision, path },
        });
        setSaveMessage(t("saved_success"));
        setSaveName("");
      }
      await loadSaved();
    } catch (cause) {
      const problem = asFailure(cause);
      setSaveFailure(problem);
      if (problem.kind === "forbidden") setSaved([]);
      else if (problem.uncertain) await loadSaved();
    } finally { setWriting(false); }
  }

  function restore(item: Saved, from = start) {
    if (!item.resources) return;
    const { query, kinds, repos: keys, revision, path } = item.resources;
    const names = keys.map(key => {
      const project = repos.find(value => value.id === key);
      return project ? `${project.owner}/${project.name}` : key;
    });
    const criteria = { query, kinds: kinds.length ? kinds : ["repository", "code"], repos: names, saved: item.name, revision: revision === "HEAD" ? "" : revision, path, ...emptySymbolFilters };
    change(criteria);
    setResumed(Boolean(from.cursor || from.after));
    updateLocation(criteria, from);
    void run(criteria, from);
  }

  return <div className="min-w-0 space-y-5">
    <form onSubmit={submit} className="panel space-y-4 p-4 sm:p-5" aria-label={t("form_label")}>
      <div className="flex h-11 items-center gap-3 border border-border bg-background px-3">
        <Search size={17} className="shrink-0 text-primary" aria-hidden />
        <input autoFocus type="search" value={query} onChange={event => change({ query: event.target.value })}
          placeholder={t(symbolMode ? "symbol_placeholder" : "query_placeholder")}
          aria-label={t(symbolMode ? "symbol_query" : "query_label")} className="min-w-0 flex-1 bg-transparent text-sm focus:outline-none" />
        <Button type="submit" disabled={pending || !canSearch}>
          {pending ? <LoaderCircle className="animate-spin" aria-hidden /> : <Search aria-hidden />}{t("search_action")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t(symbolMode ? "symbol_help" : "syntax_help")}</p>
      <details open={initial.kinds.includes("symbol")}>
        <summary className="cursor-pointer text-xs text-muted-foreground">{t("filters")}</summary>
        <fieldset className="mt-3 flex flex-wrap gap-2">
          <legend className="sr-only">{t("resource_types")}</legend>
          {kinds.map(kind => <label key={kind} className="inline-flex cursor-pointer items-center gap-1.5 border border-border px-2 py-1 text-xs">
            <input type="checkbox" checked={filters.kinds.includes(kind)} onChange={() => toggle(kind)} />{t(`kind_${kind}`)}
          </label>)}
        </fieldset>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">{t("repository_filter")}
            <select value={selected.length === 1 ? selected[0] : selected.length ? "multiple" : ""}
              onChange={event => change({ repos: event.target.value ? [event.target.value] : [] })} aria-label={t("repository_filter")} className={fieldClass}>
              <option value="">{t("all_repositories")}</option>
              {selected.length > 1 && <option value="multiple" disabled>{t("selected_repositories", { count: selected.length })}</option>}
              {repos.map(item => <option key={`${item.owner}/${item.name}`} value={`${item.owner}/${item.name}`}>{item.owner}/{item.name}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">{t("revision_filter")}
            <input value={revision} onChange={event => change({ revision: event.target.value })} placeholder={t("revision_placeholder")} className={fieldClass} />
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">{t("path_filter")}
            <input value={path} onChange={event => change({ path: event.target.value })} placeholder={t("path_placeholder")} className={fieldClass} />
          </label>
          {symbolMode && (["name", "language", "symbolKind"] as const).map(key => (
            <label key={key} className="grid min-w-0 gap-1 text-xs text-muted-foreground">{t(`symbol_${key}`)}
              <input value={filters[key]} onChange={event => change({ [key]: event.target.value })} placeholder={t(`symbol_${key}_example`)} className={fieldClass} />
            </label>
          ))}
        </div>
      </details>
      {selected.length > 1 && <p className="break-all text-xs text-muted-foreground">{t("repository_filter")} · {selected.join(", ")}</p>}
      {!symbolMode && <div className="flex flex-wrap gap-2 border-t border-border pt-3">
        <input value={saveName} onChange={event => setSaveName(event.target.value)} placeholder={t("save_name_placeholder")}
          aria-label={t("save_name_label")} className="h-9 min-w-0 flex-1 border border-border bg-background px-3 text-sm" />
        <Button type="button" variant="outline" onClick={() => void updateSaved()} disabled={writing || !saveName.trim() || !query.trim()}>{t("save_search")}</Button>
        {saveMessage && <span role="status" className="self-center text-xs text-primary">{saveMessage}</span>}
      </div>}
    </form>
    {saveFailure && <RequestFailure failure={saveFailure} message={t("save_failed")} />}
    {saved.length > 0 && <section className="panel p-4" aria-label={t("saved_searches")}>
      <h2 className="mb-3 text-sm font-semibold">{t("saved_searches")}</h2>
      {saved.map(item => <div key={item.name} className="flex items-center gap-2 border-b border-border py-2 last:border-0">
        <button type="button" className="min-w-0 flex-1 text-left text-sm break-all text-primary hover:underline" onClick={() => restore(item)}>
          {item.name}<small className="ml-2 text-muted-foreground">{item.resources?.query}</small>
        </button>
        <button type="button" aria-label={t("delete_saved", { name: item.name })} disabled={writing} onClick={() => void updateSaved(item.name)}><Trash2 size={15} aria-hidden /></button>
      </div>)}
    </section>}
    {resumed && <Button variant="outline" onClick={() => search(filters)} disabled={pending}>{t("first_page")}</Button>}
    {error && <RequestFailure failure={error.failure} message={t(error.stale ? "stale_page" : "search_failed")}
      onRetry={!error.stale && !pending ? () => void run(filters, error.from, results) : undefined} />}
    {results && <div role="status" className="text-xs text-muted-foreground">
      {t("result_count", { count })}
      {results.indexLag && ` · ${t(symbolMode ? "symbol_fallback" : "index_lag")}`}
      {(results.partial || results.incomplete) && ` · ${t(symbolMode ? "symbol_partial" : "incomplete")}`}
      {results.truncated && ` · ${t("page_limit")}`}
    </div>}
    {results && count > 0 && <section className="panel" aria-label={t(symbolMode ? "symbol_results_label" : globalMode ? "global_results_label" : "results_label")}>
      {resourceMode && results.results?.map((item, index) => {
        const Icon = iconFor(item.kind);
        return <article key={`${item.kind}:${item.repo}:${index}`} className="flex gap-3 border-b border-border p-4 last:border-0">
          <Icon size={16} className="mt-1 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1 break-words">
            <Link href={item.href || "/explore"} className="text-sm text-primary hover:underline">{item.title || item.repo}{item.kind === "code" && ` · ${t("line", { line: item.line ?? "" })}`}</Link>
            <p className="text-xs text-muted-foreground">{t(`kind_${item.kind}`)} · {item.repo}{item.score === undefined ? "" : ` · ${item.score.toFixed(1)}`}</p>
            {item.kind === "code"
              ? <pre className="mt-2 overflow-x-auto text-xs text-muted-foreground"><code><Highlight text={item.snippet ?? ""} query={query.trim()} /></code></pre>
              : <p className="mt-2 text-sm text-muted-foreground">{item.summary || item.snippet}</p>}
          </div>
        </article>;
      })}
      {symbolMode && results.symbols?.map(item => <article key={`${item.repo}:${item.path}:${item.line}:${item.name}`} className="border-b border-border p-4 last:border-0">
        <Link href={item.href} className="text-sm break-all text-primary hover:underline">{item.name}</Link>
        <p className="text-xs break-all text-muted-foreground">{item.kind} · {item.language} · {item.repo}/{item.path}:{item.line}</p>
        <pre className="mt-2 overflow-x-auto text-xs text-muted-foreground"><code><Highlight text={item.signature} query={filters.name.trim() || query.trim()} /></code></pre>
      </article>)}
      {!symbolMode && !resourceMode && results.hits?.map((hit, index) => <article key={`${hit.repo}:${hit.path}:${hit.line}:${index}`} className="border-b border-border p-4 last:border-0">
        <Link href={codeHref(hit, revision)} className="text-sm break-all text-primary hover:underline">{hit.repo}/{hit.path}</Link>
        <span className="ml-3 text-xs text-muted-foreground">{t("line", { line: hit.line })}</span>
        <pre className="mt-3 overflow-x-auto border border-border bg-background/60 p-3 text-xs text-muted-foreground"><code><Highlight text={hit.snippet} query={query.trim()} /></code></pre>
      </article>)}
      {results.truncated && !error && <div className="p-4 text-center">
        <Button variant="outline" onClick={() => more(results)} disabled={pending}>{t("load_more")}</Button>
      </div>}
    </section>}
    {results && !count && <div className="panel p-10 text-center text-sm text-muted-foreground">{t(symbolMode ? "no_symbols" : "no_results")}</div>}
  </div>;
}
