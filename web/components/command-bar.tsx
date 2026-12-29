/**
 * [INPUT]: 仓库、代码行、Issue、MR、版本和页面索引、搜索短语和键盘操作。
 * [OUTPUT]: 按权限分组的资源短链接和区分组织与个人的图标、源码行和访问权限入口，回车进入全局搜索。
 * [POS]: 顶部搜索框，真实模式仅搜索当前账号可见仓库和授权入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { ownerHref, repositoryHref } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { PixelKbd } from "./pxlkit";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, BookMarked, CircleDot, Code2, GitMerge, Search, X, ShieldCheck, UserRound, Building2 } from "lucide-react";
import { repos, type Repo } from "@/lib/fixtures";
import { repositorySettingsHref } from "@/lib/repository-settings";
import { getMembers, organizations as fixtureOrganizations } from "@/lib/directory";
import { issuesForRepo } from "@/lib/issues";
import { mergeRequestsForRepo } from "@/lib/reviews";
import type { SearchResource } from "@/lib/search/resources";
import type { ReleaseLink } from "@/lib/releases";
import { navigationStart } from "@/instrumentation-client";

const groups = ["repository", "code", "organization", "user", "issue", "merge_request", "release"] as const;
const icons = { repository: BookMarked, code: Code2, organization: Building2, user: UserRound, issue: CircleDot, merge_request: GitMerge, release: Archive };
type Match = { href: string; label: string; detail: string; icon: typeof BookMarked; group?: string };

function toMatch(item: SearchResource): Match {
  const line = item.kind === "code" ? `:${item.line}` : "";
  const detail = item.kind === "repository" || item.kind === "code" || item.kind === "organization" || item.kind === "user" ? item.summary : item.repo;
  return { href: item.href, group: item.kind, label: item.title + line, detail, icon: icons[item.kind as keyof typeof icons] ?? BookMarked };
}

export function CommandBar({ releases, remoteRepos, admin = true }: { releases: ReleaseLink[]; remoteRepos?: Repo[]; admin?: boolean }) {
  const t = useTranslations("home");
  const search = useTranslations("search");
  const entries = (remoteRepos ?? repos).flatMap(repo => {
    const name = repo.owner + "/" + repo.name;
    const href = repositoryHref(repo.owner, repo.name);
    return [
      { href, group: "repository", label: name, detail: repo.language, icon: BookMarked, tags: repo.description },
      ...(remoteRepos ? [] : issuesForRepo(name)).map(issue => ({
        group: "issue", href: href + "/issues/" + issue.number,
        label: "#" + issue.number + " " + issue.title,
        detail: name, icon: CircleDot, tags: issue.labels.join(" "),
      })),
      ...(remoteRepos ? [] : mergeRequestsForRepo(name)).map(item => ({
        group: "merge_request", href: href + "/pulls/" + item.number,
        label: "!" + item.number + " " + item.title,
        detail: name + " · " + t("merge_request"), icon: GitMerge, tags: item.source + " " + item.target,
      })),
      { href: repositorySettingsHref(repo, "access"), label: t("repository_access", {name}), icon: ShieldCheck, detail: t("repository"), tags: "rules collaborators" },
    ];
  });

  const results = [
    ...entries,
    ...releases.map(item => ({ ...item, group: "release", icon: Archive, tags: "release" })),
    { href: "/organizations", label: t("organizations"), detail: t("directory"), icon: Building2, tags: "teams members" },
    ...(remoteRepos ? [] : fixtureOrganizations).map(organization => ({ href: ownerHref(organization.name), group: "organization", label: organization.name, detail: organization.description, icon: Building2, tags: "organization team members" })),
    ...Array.from(new Map((remoteRepos ? [] : fixtureOrganizations).flatMap(organization => (getMembers(organization.name) ?? []).map(member => [member.login, member] as const))).values()).map(member => ({ href: ownerHref(member.login), group: "user", label: `${member.display} (@${member.login})`, detail: member.teams.join(" · ") || "OpenGit user", icon: UserRound, tags: "user profile member" })),
    ...(admin ? [{ href: "/admin/health", label: t("admin_health"), detail: t("instance"), icon: ShieldCheck, tags: "streams latency" },
    { href: "/account/audit", label: t("audit_log"), detail: t("instance"), icon: ShieldCheck, tags: "admin events" }] : []),
  ];
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [remote, setRemote] = useState<{ term: string; matches: Match[] }>();
  const text = query.trim();
  const term = text.toLowerCase();
  const local = results.filter(item => [item.label, item.detail, item.tags].join(" ").toLowerCase().includes(term));
  const matches = new Map<string, Match>();
  for (const item of remote?.term === text ? remote.matches : []) matches.set(item.href, item);
  for (const item of local) if (!matches.has(item.href)) matches.set(item.href, item);
  const all = [...matches.values()];
  const sections: { group?: typeof groups[number]; items: Match[] }[] = term
    ? groups.map(group => ({ group, items: all.filter(item => item.group === group).slice(0, 3) }))
    : [];
  sections.push({ group: undefined, items: term ? all.filter(item => !item.group).slice(0, 3) : all.slice(0, 12) });

  useEffect(() => {
    setRemote(undefined);
    if (!open || !text) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function find(kinds: string[], limit: number) {
      const parameters = new URLSearchParams({ query: text, limit: String(limit) });
      for (const kind of kinds) parameters.append("kind", kind);
      const response = await fetch(`/api/search?${parameters}`, { cache: "no-store", signal });
      if (!response.ok) return;
      const { data } = await response.json() as { data: { results: SearchResource[] } };
      if (signal.aborted) return;
      const matches = data.results.map(toMatch);
      setRemote(current => ({ term: text, matches: [...(current?.term === text ? current.matches : []), ...matches] }));
    }
    // 元数据在代码前排序。单独限制代码命中，避免大量议题挤掉全部源码行。
    const timer = window.setTimeout(() => {
      void find(["code"], 3).catch(() => {});
      if (remoteRepos) void find(["repository", "organization", "user", "issue", "merge_request", "release"], 24).catch(() => {});
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [open, remoteRepos, text]);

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
        router.push(term ? `/search?q=${encodeURIComponent(query.trim())}` : "/search");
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
            {term ? (matches.size ? t("search_results", {count: matches.size }) : t("no_results")) : t("search_browse")}
          </p>
          {!term && <Link href="/explore" onClick={clear} className="flex items-center justify-between border-y border-border px-4 py-3 text-xs text-primary hover:bg-muted focus:bg-muted">
            <span className="uppercase tracking-wider">{t("repositories")}</span>
            <span>{t("view_all")}</span>
          </Link>}
          {term && <Link href={`/search?q=${encodeURIComponent(query.trim())}`} onClick={clear} className="flex items-center gap-3 border-y border-border px-4 py-3 text-[13px] text-primary hover:bg-muted focus:bg-muted">
            <Code2 size={16} aria-hidden />
            <span className="min-w-0 break-words">{t("search_code_for", {query: query.trim()})}<small className="block text-xs text-muted-foreground">{t("search_code")}</small></span>
          </Link>}
          {sections.map(({ group, items }) => items.length > 0 && (
            <div key={group ?? "navigation"} role={group ? "group" : undefined} aria-label={group ? search(`kind_${group}`) : undefined}>
              {group && <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">{search(`kind_${group}`)}</p>}
              {items.map(({ href, label, detail, icon: Icon }) => (
                <Link key={href} href={href} onClick={clear} className="flex items-center gap-3 border-t border-border px-4 py-3 text-[13px] hover:bg-muted focus:bg-muted">
                  <Icon size={16} className="shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0 flex-1 break-words">{label}<small className="block truncate text-xs text-muted-foreground">{detail}</small></span>
                </Link>
              ))}
            </div>
          ))}
        </div>
      )}
    </form>
  );
}
