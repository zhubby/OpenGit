/**
 * [INPUT]: 仓库、Issue、MR、版本和页面索引、搜索短语和键盘操作。
 * [OUTPUT]: 当前语言的可通过链接或回车打开的搜索结果和资源浏览建议。
 * [POS]: 顶部搜索框，真实模式仅搜索当前账号可见仓库和授权入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { PixelKbd } from "./pxlkit";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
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
  const [focused, setFocused] = useState(false);
  const term = query.trim().toLowerCase();
  const matches = results.filter(item => [item.label, item.detail, item.tags].join(" ").toLowerCase().includes(term));
  const visibleMatches = matches.slice(0, 12);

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
  }

  return (
    <form role="search" data-expanded={focused} className="command-bar relative min-w-0 flex-1"
      onSubmit={e => {
        e.preventDefault();
        if (!term) return;
        window.dispatchEvent(new Event(navigationStart));
        router.push(`/repos?query=${encodeURIComponent(query.trim())}`);
        clear();
        input.current?.blur();
      }}
      onFocus={() => { setFocused(true); setOpen(true); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setFocused(false); setOpen(false); } }}
      onKeyDown={e => { if (e.key === "Escape") { clear(); input.current?.focus(); } }}>
      <div className="flex h-10 items-center gap-2.5 border border-border bg-background px-3 focus-within:border-primary">
        <Search size={16} className="text-muted-foreground" aria-hidden />
        <input ref={input} aria-label={t("search_label")} className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none"
          autoComplete="off" placeholder={t("search_placeholder")} value={query}
          onFocus={() => { setFocused(true); setOpen(true); }}
          onChange={e => { setQuery(e.target.value); setOpen(true); }} />
        {query ? <button type="button" aria-label={t("clear_search")} onClick={() => { clear(); input.current?.focus(); }}><X size={16}/></button>
          : <span className="hidden sm:flex"><PixelKbd>⌘ K</PixelKbd></span>}
      </div>
      {open && (
        <div className="panel absolute inset-x-0 top-full z-30 mt-1 max-h-[min(32rem,calc(100vh-7rem))] overflow-y-auto shadow-2xl">
          <p role="status" className="px-4 py-3 text-xs text-muted-foreground">
            {term ? (matches.length ? t("search_results", {count: matches.length }) : t("no_results")) : t("search_browse")}
          </p>
          {!term && <div className="border-y border-border px-4 py-2 text-[11px] uppercase tracking-wider text-primary">{t("repositories")}</div>}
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
