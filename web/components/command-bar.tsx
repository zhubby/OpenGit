/**
 * [INPUT]: 仓库、Issue、MR、版本和页面索引、搜索短语和键盘操作。
 * [OUTPUT]: 下拉链接直接打开资源，回车打开全部仓库或按关键词筛选。
 * [POS]: 顶部搜索框，真实模式仅搜索当前账号可见仓库和授权入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { PixelKbd } from "./pxlkit";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, BookMarked, CircleDot, Code2, GitMerge, Search, X, Users, ShieldCheck } from "lucide-react";
import { repos, type Repo } from "@/lib/fixtures";
import { issuesForRepo } from "@/lib/issues";
import { mergeRequestsForRepo } from "@/lib/reviews";
import type { ReleaseLink } from "@/lib/releases";
import { navigationStart } from "@/instrumentation-client";

export function CommandBar({ releases, remoteRepos, admin = true }: { releases: ReleaseLink[]; remoteRepos?: Repo[]; admin?: boolean }) {
  const t = useTranslations("home");
  const entries = (remoteRepos ?? repos).flatMap(repo => {
    const name = repo.owner + "/" + repo.name;
    const href = "/repos/" + name;
    return [
      { href, label: name, detail: repo.language, icon: BookMarked, tags: repo.description },
      ...(remoteRepos ? [] : issuesForRepo(name)).map(issue => ({
        href: href + "/issues/" + issue.number,
        label: "#" + issue.number + " " + issue.title,
        detail: name, icon: CircleDot, tags: issue.labels.join(" "),
      })),
      ...(remoteRepos ? [] : mergeRequestsForRepo(name)).map(item => ({
        href: href + "/pulls/" + item.number,
        label: "!" + item.number + " " + item.title,
        detail: name + " · " + t("merge_request"), icon: GitMerge, tags: item.source + " " + item.target,
      })),
      { href: href + "/access", label: t("repository_access", {name}), icon: ShieldCheck, detail: t("repository"), tags: "rules collaborators" },
    ];
  });

  const results = [
    ...entries,
    ...releases.map(item => ({ ...item, icon: Archive, tags: "release" })),
    { href: "/orgs", label: t("organizations"), detail: t("directory"), icon: Users, tags: "teams members" },
    ...(admin ? [{ href: "/admin/health", label: t("admin_health"), detail: t("instance"), icon: ShieldCheck, tags: "streams latency" },
    { href: "/account/audit", label: t("audit_log"), detail: t("instance"), icon: ShieldCheck, tags: "admin events" }] : []),
  ];
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [remoteMatches, setRemoteMatches] = useState<Array<{ href: string; label: string; detail: string; icon: typeof BookMarked }>>([]);
  const searchRequest = useRef<AbortController | null>(null);
  const searchSequence = useRef(0);
  const term = query.trim().toLowerCase();
  const matches = [...remoteMatches, ...results.filter(item => [item.label, item.detail, item.tags].join(" ").toLowerCase().includes(term))];
  const visibleMatches = matches.slice(0, 12);

  useEffect(() => {
    if (!remoteRepos || !term) {
      searchRequest.current?.abort();
      setRemoteMatches([]);
      return;
    }
    const sequence = ++searchSequence.current;
    searchRequest.current?.abort();
    const controller = new AbortController();
    searchRequest.current = controller;
    const timer = window.setTimeout(async () => {
      try {
        const parameters = new URLSearchParams({ query: query.trim() });
        parameters.append("kind", "repository");
        parameters.append("kind", "issue");
        parameters.append("kind", "merge_request");
        parameters.append("kind", "release");
        const response = await fetch(`/api/search?${parameters}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const payload = await response.json() as { data?: { results?: Array<{ kind?: string; title?: string; summary?: string; href?: string }> } };
        if (sequence !== searchSequence.current) return;
        const iconFor = (kind: string) => kind === "issue" ? CircleDot : kind === "merge_request" || kind === "mr" ? GitMerge : BookMarked;
        setRemoteMatches((payload.data?.results ?? []).map(item => ({ href: item.href ?? "/repos", label: item.title ?? "", detail: item.summary ?? "", icon: iconFor(item.kind ?? "repository") })));
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) setRemoteMatches([]);
      }
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, remoteRepos, term]);

  useLayoutEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    }
    document.addEventListener("keydown", shortcut, true);
    return () => document.removeEventListener("keydown", shortcut, true);
  }, []);

  function clear() {
    setQuery("");
    setOpen(false);
    input.current?.blur();
  }

  return (
    <form role="search" data-expanded={open} className="command-bar relative min-w-0 flex-1"
      onSubmit={e => {
        e.preventDefault();
        window.dispatchEvent(new Event(navigationStart));
        router.push(term ? `/repos?query=${encodeURIComponent(query.trim())}` : "/repos");
        clear();
      }}
      onFocus={() => setOpen(true)}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onMouseDown={e => {
        // WebKit 点击链接或按钮时会先让输入框失焦，保持焦点至 click 完成。
        if (e.target instanceof Element && e.target.closest("a, button")) e.preventDefault();
      }}
      onKeyDown={e => { if (e.key === "Escape") { clear(); (e.target as HTMLElement).blur(); } }}>
      <div className="flex h-9 items-center gap-2.5 border border-border bg-background px-3 focus-within:border-primary">
        <Search size={16} className="text-muted-foreground" aria-hidden />
        <input ref={input} aria-label={t("search_label")} className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none"
          autoComplete="off" placeholder={t("search_placeholder")} value={query}
          onChange={e => { setQuery(e.target.value); setOpen(true); }} />
        {query ? <button type="button" aria-label={t("clear_search")} className="flex size-7 items-center justify-center"
          onClick={() => { setQuery(""); setOpen(true); input.current?.focus(); }}><X size={16}/></button>
          : <span className="hidden sm:flex"><PixelKbd>⌘ K</PixelKbd></span>}
      </div>
      {open && (
        <div className="panel absolute inset-x-0 top-full z-30 mt-1 max-h-[min(32rem,calc(100vh-7rem))] overflow-y-auto shadow-2xl">
          <p role="status" className="px-4 py-3 text-xs text-muted-foreground">
            {term ? (matches.length ? t("search_results", {count: matches.length }) : t("no_results")) : t("search_browse")}
          </p>
          {!term && <Link href="/repos" onClick={clear} className="flex items-center justify-between border-y border-border px-4 py-3 text-xs text-primary hover:bg-muted focus:bg-muted">
            <span className="uppercase tracking-wider">{t("repositories")}</span>
            <span>{t("view_all")}</span>
          </Link>}
          {term && <Link href={`/search?q=${encodeURIComponent(query.trim())}`} onClick={clear} className="flex items-center gap-3 border-y border-border px-4 py-3 text-[13px] text-primary hover:bg-muted focus:bg-muted">
            <Code2 size={16} aria-hidden />
            <span className="min-w-0 break-words">{t("search_code_for", {query: query.trim()})}<small className="block text-xs text-muted-foreground">{t("search_code")}</small></span>
          </Link>}
          {visibleMatches.map(({ href, label, detail, icon: Icon }) => (
            <Link key={href} href={href} onClick={clear} className="flex items-center gap-3 border-t border-border px-4 py-3 text-[13px] hover:bg-muted focus:bg-muted">
              <Icon size={16} className="text-primary" aria-hidden />
              <span className="min-w-0 break-words">{label}<small className="block text-xs text-muted-foreground">{detail}</small></span>
            </Link>
          ))}
        </div>
      )}
    </form>
  );
}
