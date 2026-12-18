/**
 * [INPUT]: 仓库、Issue、MR、版本和页面索引、搜索短语和键盘操作。
 * [OUTPUT]: 可通过链接或回车打开的搜索结果。
 * [POS]: 工作区顶栏，原型仅在本地过滤。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { PixelKbd } from "./pxlkit";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { Archive, BookMarked, CircleDot, GitMerge, Search, X, Users, ShieldCheck } from "lucide-react";
import { repos } from "@/lib/fixtures";
import { issuesForRepo } from "@/lib/issues";
import { mergeRequestsForRepo } from "@/lib/reviews";
import type { ReleaseLink } from "@/lib/releases";

const entries = repos.flatMap(repo => {
  const name = repo.owner + "/" + repo.name;
  const href = "/repos/" + name;
  return [
    { href, label: name, detail: repo.language, icon: BookMarked, tags: repo.description },
    ...issuesForRepo(name).map(issue => ({
      href: href + "/issues/" + issue.number,
      label: "#" + issue.number + " " + issue.title,
      detail: name, icon: CircleDot, tags: issue.labels.join(" "),
    })),
    ...mergeRequestsForRepo(name).map(item => ({
      href: href + "/pulls/" + item.number,
      label: "!" + item.number + " " + item.title,
      detail: name + " · merge request", icon: GitMerge, tags: item.source + " " + item.target,
    })),
    { href: href + "/access", label: name + " access", icon: ShieldCheck, detail: "Repository", tags: "rules collaborators" },
  ];
});

export function CommandBar({ releases }: { releases: ReleaseLink[] }) {
  const results = [
    ...entries,
    ...releases.map(item => ({ ...item, icon: Archive, tags: "release" })),
    { href: "/orgs", label: "Organizations", detail: "Directory", icon: Users, tags: "teams members" },
    { href: "/admin/health", label: "Admin health", detail: "Instance", icon: ShieldCheck, tags: "streams latency" },
    { href: "/admin/audit", label: "Audit log", detail: "Instance", icon: ShieldCheck, tags: "admin events" },
  ];
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const term = query.trim().toLowerCase();
  const matches = results.filter(item => [item.label, item.detail, item.tags].join(" ").toLowerCase().includes(term));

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
    <form role="search" className="relative min-w-0 flex-1"
      onSubmit={e => {
        e.preventDefault();
        if (term && matches.length) { router.push(matches[0].href); clear(); input.current?.blur(); }
      }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => { if (e.key === "Escape") { clear(); input.current?.focus(); } }}>
      <div className="flex h-10 items-center gap-2.5 border border-border bg-background px-3 focus-within:border-primary">
        <Search size={16} className="text-muted-foreground" aria-hidden />
        <input ref={input} aria-label="Search workspace" className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none"
          autoComplete="off" autoFocus placeholder="Search workspace…" value={query}
          onFocus={() => setOpen(true)}
          onChange={e => { setQuery(e.target.value); setOpen(true); }} />
        {query ? <button type="button" aria-label="Clear search" onClick={() => { clear(); input.current?.focus(); }}><X size={16}/></button>
          : <span className="hidden sm:flex"><PixelKbd>⌘ K</PixelKbd></span>}
      </div>
      {open && term && (
        <div className="panel absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto shadow-2xl">
          <p role="status" className="px-4 py-3 text-xs text-muted-foreground">
            {matches.length ? matches.length + (matches.length === 1 ? " result" : " results") : "No workspace results."}
          </p>
          {matches.map(({ href, label, detail, icon: Icon }) => (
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
