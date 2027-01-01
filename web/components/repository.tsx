/**
 * [INPUT]: 已匹配仓库、已核验的所有者类型、当前路由、仓库订阅状态和当前账号的仓库偏好。
 * [OUTPUT]: 所有者与仓库短链接、关注和星标、按用途分组的双语导航和议题数，统计与 Git 标签按需加载，历史与详情沿用代码分区。
 * [POS]: 仓库页面的客户端导航，换行时保留相邻入口配对，访问权限由仓库设置进入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { ownerHref, repositoryHref } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { PixelIcon, type Glyph } from "./pixel-icons";
import { Bell, BellOff, BookMarked, Star } from "lucide-react";
import { issuesForRepo } from "@/lib/issues";
import type { Repo } from "@/lib/fixtures";
import { repositorySettingsHref } from "@/lib/repository-settings";
import { useDemo } from "./demo-state";
import { useRepositoryEvents } from "./repository-events";
import { ClickSpark } from "./react-bits/click-spark";
import { Button } from "./ui/button";

type RepoLink = { label: string; href: string; icon: Glyph; count?: number; prefetch?: false };

export function RepoChrome({ repo, ownerKind, issueCount, children }: { repo: Repo; ownerKind: "organization" | "user" | null; issueCount?: number; children: React.ReactNode }) {
  const t = useTranslations("repository");
  const path = usePathname();
  const live = useRepositoryEvents();
  const { isStarred, setStar, isWatched, setWatch, isMuted, setMute } = useDemo();
  const [starStatus, setStarStatus] = useState<"idle" | "saving" | "added" | "failed">("idle");
  const [preferenceStatus, setPreferenceStatus] = useState<"idle" | "saving" | "failed">("idle");
  const name = repo.owner + "/" + repo.name;
  const base = repositoryHref(repo.owner, repo.name);
  const saved = isStarred(repo);
  const watching = isWatched(repo);
  const muted = isMuted(repo);
  const count = issueCount ?? issuesForRepo(name).filter(item => item.state === "OPEN").length;
  const groups: [RepoLink, RepoLink][] = [
    [
      { label: t("overview"), href: base, icon: "repo" },
      { label: t("code"), href: base + "/tree", icon: "code" },
    ],
    [
      { label: t("issues"), href: base + "/issues", icon: "issue", count },
      { label: t("mrs"), href: base + "/pulls", icon: "merge" },
    ],
    [
      { label: t("forum"), href: base + "/forum", icon: "forum", prefetch: false },
      { label: t("wiki"), href: base + "/wiki", icon: "wiki", prefetch: false },
    ],
    [
      { label: t("releases"), href: base + "/releases", icon: "release" },
      { label: t("tags"), href: base + "/tags", icon: "tag", prefetch: false },
    ],
    [
      { label: t("code_statistics"), href: base + "/stats", icon: "stats", prefetch: false },
      { label: t("settings"), href: repositorySettingsHref(repo), icon: "settings", prefetch: false },
    ],
  ];
  const renderLink = ({ label, href, icon, count, prefetch }: RepoLink) => {
    const [pathname] = href.split("?");
    const active = path === pathname || (pathname !== base && path.startsWith(pathname + "/"))
      || (icon === "code" && (path === base + "/commits" || path.startsWith(base + "/commit/")));
    return <Link key={href} href={href} prefetch={prefetch} aria-current={active ? "page" : undefined}
      className="flex items-center justify-center gap-1.5 border-b-2 border-transparent py-3 text-center text-xs text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:text-primary sm:shrink-0 sm:whitespace-nowrap md:text-sm">
      <span className="hidden min-[56rem]:flex"><PixelIcon name={icon} active={active} /></span>{label}
      {count !== undefined && <span className="bg-muted px-1.5 text-xs text-[var(--amber)]">{count}</span>}
    </Link>;
  };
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
  async function toggleWatch() {
    if (preferenceStatus === "saving") return;
    setPreferenceStatus("saving");
    try { await setWatch(repo, !watching); setPreferenceStatus("idle"); }
    catch { setPreferenceStatus("failed"); }
  }
  async function toggleMute() {
    if (preferenceStatus === "saving") return;
    setPreferenceStatus("saving");
    try { await setMute(repo, !muted); setPreferenceStatus("idle"); }
    catch { setPreferenceStatus("failed"); }
  }
  const Heading = path === base || path.startsWith(base + "/tree") ? "h1" : "div";
  return <>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
      <Heading className="flex min-w-0 items-center gap-3 text-xl font-semibold sm:text-2xl">
        <BookMarked className="shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 break-all">
          {ownerKind ? <Link href={ownerHref(repo.owner)} className="font-normal text-muted-foreground hover:text-primary hover:underline">{repo.owner}</Link>
            : <span className="font-normal text-muted-foreground">{repo.owner}</span>}
          <span className="font-normal text-muted-foreground">/</span>
          <Link href={base} className="hover:text-primary hover:underline">{repo.name}</Link>
        </span>
      </Heading>
      <div className="repo-actions flex flex-wrap items-center gap-2 max-sm:[&_button]:px-2">
        <Button variant="outline" aria-pressed={watching} disabled={preferenceStatus === "saving"} onClick={() => void toggleWatch()}>
          <Bell className={watching ? "text-primary" : ""} aria-hidden />
          {watching ? t("watching") : t("watch")}
        </Button>
        <Button variant="outline" aria-pressed={muted} aria-label={muted ? t("muted") : t("mute")} disabled={preferenceStatus === "saving"} onClick={() => void toggleMute()}>
          {muted ? <BellOff className="text-primary" aria-hidden /> : <BellOff aria-hidden />}
          {muted ? t("muted") : t("mute")}
        </Button>
        <Button variant="outline" aria-label={saved ? t("starred") : t("star")} aria-pressed={saved} disabled={starStatus === "saving"} onClick={toggleStar}>
          <span className="relative inline-flex shrink-0 text-[var(--amber)]" aria-hidden>
            <Star fill={saved ? "currentColor" : "none"} />
            {saved && starStatus === "added" && <ClickSpark onComplete={() => setStarStatus("idle")} />}
          </span>
          {saved ? t("starred") : t("star")} {repo.stars === null ? "" : repo.stars + Number(saved)}
        </Button>
      </div>
    </div>
    {starStatus === "failed" && <p role="alert" className="mb-3 text-sm text-destructive">{t("star_failed")}</p>}
    {preferenceStatus === "failed" && <p role="alert" className="mb-3 text-sm text-destructive">{t("preference_failed")}</p>}
    <nav aria-label={t("repository_navigation")} data-stream-status={live?.status}
      data-event-ids={live?.events.map(event => event.id).join(" ")}
      className="mb-6 grid grid-cols-2 gap-x-2 border-b border-border sm:flex sm:flex-wrap sm:gap-x-4 lg:gap-x-7">
      {groups.map(group => (
        <span key={group[0].href} className="grid grid-cols-2 gap-x-[inherit] last:col-span-full sm:flex">
          {group.map(renderLink)}
        </span>
      ))}
    </nav>
    {children}
  </>;
}
