/**
 * [INPUT]: 搜索短语、可见仓库列表与代码检索筛选条件。
 * [OUTPUT]: 跨仓代码命中、分页续读、片段高亮和定位源码行的短链接。
 * [POS]: 代码搜索页面的客户端交互，不直接持有上游凭证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { repositoryHref } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { FormEvent, useEffect, useRef, useState } from "react";
import { AlertCircle, ChevronDown, FileCode2, LoaderCircle, Search, SlidersHorizontal } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { Button } from "@/components/ui/button";

type SearchHit = { repo: string; path: string; line: string; snippet: string; oid: string };
type SearchResponse = { data: { hits: SearchHit[]; next: string; cursor?: string; truncated: boolean; incomplete?: boolean; partial?: boolean; indexLag?: boolean }; error?: { message?: string } };

function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const pieces = text.split(new RegExp(`(${escapeRegExp(query)})`, "ig"));
  return <>{pieces.map((piece, index) => piece.toLowerCase() === query.toLowerCase() ? <mark key={index} className="bg-primary/30 px-0.5 text-foreground">{piece}</mark> : <span key={index}>{piece}</span>)}</>;
}

function hitHref(hit: SearchHit, revision: string): string {
  const [owner, name] = hit.repo.split("/", 2);
  const path = hit.path.split("/").map(encodeURIComponent).join("/");
  const params = revision ? `?ref=${encodeURIComponent(revision)}` : "";
  return `${repositoryHref(owner, name)}/tree/${path}${params}#L${encodeURIComponent(hit.line)}`;
}

export function CodeSearch({ repos, initialQuery = "" }: { repos: Repo[]; initialQuery?: string }) {
  const t = useTranslations("search");
  const [query, setQuery] = useState(initialQuery);
  const [selectedRepo, setSelectedRepo] = useState("");
  const [revision, setRevision] = useState("");
  const [path, setPath] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [next, setNext] = useState("0");
  const [cursor, setCursor] = useState("");
  const [pending, setPending] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState("");
  const [incomplete, setIncomplete] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const sequenceRef = useRef(0);

  async function search(reset: boolean) {
    const term = query.trim();
    if (!term) {
      setError(t("query_required"));
      setHits([]);
      setSearched(true);
      return;
    }
    const sequence = ++sequenceRef.current;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setPending(true);
    setError("");
    const params = new URLSearchParams({ query: term, limit: "50", ...(reset ? {} : (cursor ? { cursor } : { after: next })) });
    if (selectedRepo) params.set("repo", selectedRepo);
    if (revision.trim()) params.set("revision", revision.trim());
    if (path.trim()) params.set("path", path.trim());
    try {
      const response = await fetch(`/api/search?${params}`, { cache: "no-store", signal: controller.signal });
      const payload = await response.json() as SearchResponse;
      if (!response.ok || !payload.data) throw new Error(payload.error?.message || t("search_failed"));
      if (sequence !== sequenceRef.current) return;
      setHits(previous => reset ? payload.data.hits : [...previous, ...payload.data.hits]);
      setNext(payload.data.next);
      setCursor(payload.data.cursor ?? "");
      setIncomplete(Boolean(payload.data.incomplete ?? payload.data.partial));
      setTruncated(payload.data.truncated);
      setSearched(true);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      if (sequence !== sequenceRef.current) return;
      setError(cause instanceof Error ? cause.message : t("search_failed"));
      if (reset) setHits([]);
      setSearched(true);
    } finally {
      if (sequence === sequenceRef.current) setPending(false);
    }
  }

  useEffect(() => {
    if (initialQuery.trim()) void search(true);
    // 仅使用地址栏初始查询，后续输入必须由用户提交。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (selectedRepo) params.set("repo", selectedRepo);
    if (revision.trim()) params.set("revision", revision.trim());
    if (path.trim()) params.set("path", path.trim());
    window.history.replaceState(null, "", `/search${params.toString() ? `?${params}` : ""}`);
    void search(true);
  }

  return <div className="space-y-5">
    <form onSubmit={submit} className="panel space-y-4 p-4 sm:p-5" aria-label={t("form_label")}>
      <label className="flex h-11 items-center gap-3 border border-border bg-background px-3 focus-within:border-primary">
        <Search size={17} className="shrink-0 text-primary" aria-hidden />
        <input autoFocus type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t("query_placeholder")} aria-label={t("query_label")} className="min-w-0 flex-1 bg-transparent text-sm focus:outline-none" />
        <Button type="submit" aria-label={t("search_action")} disabled={pending || !query.trim()}>{pending ? <LoaderCircle className="animate-spin" aria-hidden /> : <Search aria-hidden />}<span className="hidden sm:inline">{t("search_action")}</span></Button>
      </label>
      <details className="group border-t border-border pt-3">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground"><SlidersHorizontal size={15} aria-hidden />{t("filters")}<ChevronDown size={14} className="transition-transform group-open:rotate-180" aria-hidden /></summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-xs text-muted-foreground">{t("repository_filter")}
            <select value={selectedRepo} onChange={event => setSelectedRepo(event.target.value)} aria-label={t("repository_filter")} className="h-10 border border-border bg-background px-3 text-sm text-foreground">
              <option value="">{t("all_repositories")}</option>
              {repos.map(repo => <option key={`${repo.owner}/${repo.name}`} value={`${repo.owner}/${repo.name}`}>{repo.owner}/{repo.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-xs text-muted-foreground">{t("revision_filter")}
            <input value={revision} onChange={event => setRevision(event.target.value)} aria-label={t("revision_filter")} placeholder={t("revision_placeholder")} className="h-10 border border-border bg-background px-3 text-sm text-foreground focus:border-primary focus:outline-none" />
          </label>
          <label className="grid gap-1 text-xs text-muted-foreground">{t("path_filter")}
            <input value={path} onChange={event => setPath(event.target.value)} aria-label={t("path_filter")} placeholder={t("path_placeholder")} className="h-10 border border-border bg-background px-3 text-sm text-foreground focus:border-primary focus:outline-none" />
          </label>
        </div>
      </details>
    </form>

    {error && <div role="alert" className="panel flex items-start gap-3 border-red-500/50 p-4 text-sm"><AlertCircle size={18} className="mt-0.5 shrink-0 text-red-400" aria-hidden /><span>{error}</span></div>}
    {searched && !error && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span role="status">{t("result_count", { count: hits.length })}</span>{(incomplete || truncated) && <span className="text-amber-300">{incomplete ? t("incomplete") : t("page_limit")}</span>}</div>}
    {searched && !error && hits.length > 0 && <section className="panel" aria-label={t("results_label")}>
      {hits.map((hit, index) => <article key={`${hit.repo}:${hit.path}:${hit.line}:${hit.oid}:${index}`} className="border-b border-border p-4 last:border-0 sm:p-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <FileCode2 size={15} className="shrink-0 text-primary" aria-hidden />
          <Link href={hitHref(hit, revision)} className="min-w-0 break-all text-sm text-primary hover:underline">{hit.repo}/{hit.path}</Link>
          <span className="shrink-0">{t("line", { line: hit.line })}</span>
        </div>
        <pre className="mt-3 overflow-x-auto border border-border bg-background/60 p-3 text-[12px] leading-6 text-muted-foreground"><code><Highlight text={hit.snippet} query={query.trim()} /></code></pre>
      </article>)}
      {(next !== "0" || cursor) && truncated && <div className="border-t border-border p-4 text-center"><Button variant="outline" onClick={() => void search(false)} disabled={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden /> : null}{t("load_more")}</Button></div>}
    </section>}
    {searched && !error && !hits.length && <div className="panel p-10 text-center text-sm text-muted-foreground">{t("no_results")}</div>}
  </div>;
}
