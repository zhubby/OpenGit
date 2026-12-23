/**
 * [INPUT]: 当前代码 ref、可用分支和切换链接。
 * [OUTPUT]: 保留当前路径、切换分支时重置分页的下拉选择器。
 * [POS]: 代码浏览和提交历史共用的分支导航。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, GitBranch } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { treeHref } from "@/lib/tree";
import { historyHref } from "@/lib/commit-links";

export function CodeRefSelector({ owner, repo, path, revision, refs, view = "tree" }: {
  owner: string;
  repo: string;
  path: string[];
  revision: string;
  refs: string[];
  view?: "tree" | "history";
}) {
  const t = useTranslations("repository");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    function closeOnOutside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOnOutside);
    return () => document.removeEventListener("pointerdown", closeOnOutside);
  }, []);

  function focusMenuItem(position: "first" | "last") {
    requestAnimationFrame(() => {
      const items = root.current?.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]');
      if (!items?.length) return;
      items[position === "first" ? 0 : items.length - 1]?.focus();
    });
  }

  function moveMenuItem(current: HTMLAnchorElement, offset: number) {
    const items = Array.from(root.current?.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]') ?? []);
    const index = items.indexOf(current);
    items[(index + offset + items.length) % items.length]?.focus();
  }

  return <div ref={root} className="group relative min-w-0 max-w-full" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={trigger} type="button" aria-label={t("select_branch")} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId}
      onClick={() => setOpen(value => !value)} onKeyDown={event => {
        if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); focusMenuItem("first"); }
        if (event.key === "ArrowUp") { event.preventDefault(); setOpen(true); focusMenuItem("last"); }
        if (event.key === "Escape" && open) { event.preventDefault(); setOpen(false); }
      }}
      className="flex h-9 w-[min(16rem,calc(100vw-2rem))] max-w-full min-w-36 cursor-pointer items-center gap-2 border border-border bg-card px-3 text-xs font-semibold text-foreground hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
      <GitBranch aria-hidden="true" className="size-4 text-primary" />
      <span className="min-w-0 flex-1 truncate">{revision}</span>
      <ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <div id={menuId} className="panel absolute left-0 top-full z-30 mt-1 w-64 max-w-[calc(100vw-2rem)] max-h-72 overflow-y-auto p-1 shadow-2xl" role="menu" aria-label={t("branches")}>
      {refs.map(ref => <Link key={ref} role="menuitem" aria-current={revision === ref ? "page" : undefined}
        href={view === "history" ? historyHref(owner, repo, ref, path.join("/")) : treeHref(owner, repo, path, ref)}
        onClick={() => setOpen(false)} onKeyDown={event => {
          if (event.key === "ArrowDown") { event.preventDefault(); moveMenuItem(event.currentTarget, 1); }
          if (event.key === "ArrowUp") { event.preventDefault(); moveMenuItem(event.currentTarget, -1); }
          if (event.key === "Home") { event.preventDefault(); focusMenuItem("first"); }
          if (event.key === "End") { event.preventDefault(); focusMenuItem("last"); }
          if (event.key === "Escape") { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
        }}
        className={`flex min-w-0 items-center gap-2 px-3 py-2 text-xs hover:bg-muted hover:text-primary focus-visible:bg-muted focus-visible:outline-none ${revision === ref ? "bg-primary/10 text-primary" : "text-foreground"}`}>
        <span className={`size-1.5 shrink-0 rounded-full ${revision === ref ? "bg-primary" : "bg-transparent"}`} aria-hidden="true" />
        <span className="min-w-0 flex-1 break-all">{ref}</span>
      </Link>)}
    </div>}
  </div>;
}
