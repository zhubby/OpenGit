/**
 * [INPUT]: 已匹配仓库、当前路由和当前账号的仓库偏好。
 * [OUTPUT]: 本地化的仓库标题、星标保存后的像素火花与失败反馈、分区导航、基础设置与完整 Issue 数。
 * [POS]: 仓库页面的客户端导航。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { PixelIcon, type Glyph } from "./pixel-icons";
import { Bell, BookMarked, Copy, Star } from "lucide-react";
import { issuesForRepo } from "@/lib/issues";
import type { Repo } from "@/lib/fixtures";
import { useDemo } from "./demo-state";
import { ClickSpark } from "./react-bits/click-spark";
import { Button } from "./ui/button";

export function RepoChrome({ repo, issueCount, children }: { repo: Repo; issueCount?: number; children: React.ReactNode }) {
  const t = useTranslations("repository");
  const path = usePathname();
  const { isStarred, setStar, watched, toggleWatch } = useDemo();
  const [starStatus, setStarStatus] = useState<"idle" | "saving" | "added" | "failed">("idle");
  const [copyStatus, setCopyStatus] = useState("");
  const name = repo.owner + "/" + repo.name;
  const base = "/repos/" + name;
  const saved = isStarred(repo);
  const watching = watched.includes(name);
  const count = issueCount ?? issuesForRepo(name).filter(item => item.state === "OPEN").length;
  const links: { label: string; href: string; icon: Glyph; count?: number }[] = [
    { label: t("overview"), href: base, icon: "repo" },
    { label: t("code"), href: base + "/tree", icon: "code" },
    { label: t("issues"), href: base + "/issues", icon: "issue", count },
    { label: t("mrs"), href: base + "/pulls", icon: "merge" },
    { label: t("releases"), href: base + "/releases", icon: "tag" },
    { label: t("access"), href: base + "/access", icon: "access" },
  ];
  if (Number(repo.role) >= 4) links.push({ label: t("settings"), href: base + "/settings", icon: "access" });
  async function toggleStar() {
    if (starStatus === "saving") return;
    setStarStatus("saving");
    try {
      await setStar(repo, !saved);
    } catch {
      setStarStatus("failed");
      return;
    }
    const animate = !saved && window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
    setStarStatus(animate ? "added" : "idle");
  }
  async function copyAddress() {
    const address = window.location.origin + base;
    try {
      await navigator.clipboard.writeText(address);
      setCopyStatus(t("address_copied"));
    } catch {
      setCopyStatus(address);
    }
  }
  const Heading = path === base || path.startsWith(base + "/tree") ? "h1" : "div";
  return <>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
      <div>
        <Link href="/repos" className="terminal-link">{t("all_repositories")}</Link>
        <Heading className="mt-2 flex items-center gap-3 text-xl font-semibold sm:text-2xl">
          <BookMarked className="text-primary" aria-hidden />
          <Link href={base} className="break-all hover:text-primary">
            <span className="font-normal text-muted-foreground">{repo.owner}/</span>{repo.name}
          </Link>
        </Heading>
      </div>
      <div className="repo-actions flex flex-wrap items-center gap-2 max-sm:[&_button]:px-2">
        <Button variant="outline" onClick={copyAddress}><Copy aria-hidden /> {t("copy_link")}</Button>
        <Button variant="outline" aria-pressed={watching} onClick={() => toggleWatch(name)}>
          <Bell className={watching ? "text-primary" : ""} aria-hidden />
          {watching ? t("watching") : t("watch")}
        </Button>
        <Button variant="outline" aria-pressed={saved} disabled={starStatus === "saving"} onClick={toggleStar}>
          <span className="relative inline-flex shrink-0 text-[var(--amber)]" aria-hidden>
            <Star fill={saved ? "currentColor" : "none"} />
            {saved && starStatus === "added" && <ClickSpark onComplete={() => setStarStatus("idle")} />}
          </span>
          {saved ? t("starred") : t("star")} {repo.stars === null ? "" : repo.stars + Number(saved)}
        </Button>
      </div>
    </div>
    {starStatus === "failed" && <p role="alert" className="mb-3 text-sm text-destructive">{t("star_failed")}</p>}
    <p role="status" className="mb-3 break-all text-xs text-primary empty:hidden">{copyStatus}</p>
    <nav aria-label={t("repository_navigation")} className="mb-6 grid grid-cols-3 gap-x-2 border-b border-border sm:flex sm:gap-4 lg:gap-7">
      {links.map(({ label, href, icon, count }) => {
        const active = path === href || (href !== base && path.startsWith(href + "/"));
        return <Link key={href} href={href} aria-current={active ? "page" : undefined}
          className="flex items-center justify-center gap-1.5 border-b-2 border-transparent py-3 text-xs text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:text-primary md:text-sm">
          <span className="hidden md:flex"><PixelIcon name={icon} active={active} /></span>{label}
          {count !== undefined && <span className="bg-muted px-1.5 text-xs text-[var(--amber)]">{count}</span>}
        </Link>;
      })}
    </nav>
    {children}
  </>;
}
