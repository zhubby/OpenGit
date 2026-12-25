/**
 * [INPUT]: 仓库、个人主页活动快照、当前账号的星标状态。
 * [OUTPUT]: 当前语言的可导航仓库列表和最近活动。
 * [POS]: 个人主页活动与仓库列表、星标仓库共用的仓库行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { DisplayTime, EventAction } from "@/components/localized-data";
import Link from "next/link";
import { PixelIcon } from "./pixel-icons";
import { ArrowUpRight, GitBranch, Globe2, LockKeyhole, Star } from "lucide-react";
import type { Event, Repo } from "@/lib/fixtures";
import { Avatar } from "./pixels";
import { useDemo } from "./demo-state";

export function ActivityStream({ items }: { items: Event[] }) {
  const t = useTranslations("home");
  return <section className="panel" aria-label={t("recent_activity")}>
    <div className="panel-heading">
      <h2 className="section-label"><PixelIcon name="feed" />{t("activity")}</h2>
    </div>
    <ol className="flex flex-col px-4 sm:px-5">
      {items.map(event => (
        <li key={event.id} data-event-id={event.id} className="border-b border-border last:border-b-0">
          <Link href={"/repos/" + event.repo + (event.number ? "/issues/" + event.number : "/tree" + (event.branch ? "?ref=" + encodeURIComponent(event.branch) : ""))}
            className="group flex items-start gap-3 py-4 text-[13px] leading-5">
            <Avatar name={event.actor} />
            <span className="min-w-0">
              <span className="group-hover:text-primary"><strong>{event.actor}</strong> <EventAction action={event.action} number={event.number} branch={event.branch} count={event.count} /></span>
              <span className="mt-1 block text-xs text-muted-foreground">{event.repo} · <DisplayTime value={event.created} /></span>
            </span>
          </Link>
        </li>
      ))}
    </ol>
    {!items.length && <p className="p-5 text-sm text-muted-foreground">{t("no_recent_activity")}</p>}
  </section>;
}

export function RepoRow({ repo }: { repo: Repo }) {
  const t = useTranslations("home");
  const { isStarred, remote } = useDemo();
  const name = repo.owner + "/" + repo.name;
  const saved = isStarred(repo);
  const color = repo.language === "Rust" ? "var(--amber)" : repo.language === "TypeScript" ? "var(--blue)" : "var(--green)";
  const Privacy = repo.visibility === "PRIVATE" ? LockKeyhole : Globe2;
  return <Link href={"/repos/" + name} aria-label={t("open_repository", {name})}
    className="group flex items-center justify-between gap-2 border-b border-border px-4 py-4 last:border-b-0 hover:bg-muted sm:px-5">
    <div className="min-w-0">
      <div className="flex items-center gap-2 text-[15px] font-semibold text-primary">
        <span className="break-all"><span className="font-normal text-muted-foreground">{repo.owner}/</span>{repo.name}</span>
        <Privacy size={13} className="text-muted-foreground" aria-label={t(repo.visibility === "PRIVATE" ? "private" : "public")} />
      </div>
      <p className="mt-1 text-[13px] leading-5">{repo.description}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><i className="size-2" style={{backgroundColor: color}}/>{repo.language === "Unknown" ? t("unknown_language") : repo.language}</span>
        <span className="flex items-center gap-1"><GitBranch size={13} aria-hidden />{repo.branch}</span>
        <span className="flex items-center gap-1"><Star size={13} className={saved ? "text-[var(--amber)]" : ""} fill={saved ? "currentColor" : "none"} aria-hidden />{repo.stars === null ? "—" : repo.stars + (remote ? Number(saved) - Number(repo.starred) : Number(saved))}</span>
        <span>{repo.updated ? <DisplayTime value={repo.updated} /> : t("unknown_time")}</span>
      </div>
    </div>
    <ArrowUpRight size={18} className="text-muted-foreground group-hover:text-primary" aria-hidden />
  </Link>;
}
