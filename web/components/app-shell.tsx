/**
 * [INPUT]: 仓库、历史或实时共享活动、当前账号的星标状态。
 * [OUTPUT]: 当前语言的可导航仓库列表和实时活动，fixture单仓保留手动示例回放。
 * [POS]: 个人主页、探索、星标仓库及仓库总览通用内容，复用布局的唯一订阅。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { DisplayTime, EventAction } from "@/components/localized-data";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PixelIcon } from "./pixel-icons";
import { ArrowUpRight, GitBranch, LockKeyhole, Play, Square, Star, Users } from "lucide-react";
import { events as fixtureEvents, type Event, type Repo } from "@/lib/fixtures";
import { Avatar } from "./pixels";
import { useDemo } from "./demo-state";
import { useRepositoryEvents } from "./repository-events";

export function ActivityStream({ repo, items = fixtureEvents, history = false }: { repo?: string; items?: Event[]; history?: boolean }) {
  const t = useTranslations("workspace");
  const live = useRepositoryEvents();
  const liveEvents: Event[] | undefined = live && live.repo === repo ? live.events.map(event => ({ ...event, repo: live.repo, number: event.number === "0" ? undefined : event.number, created: new Date(Number(event.created) * 1000).toISOString() })) : undefined;
  const visibleEvents = (liveEvents ?? items).filter(event => !repo || event.repo === repo);
  const [pending, setPending] = useState<number | null>(null);
  const replaying = pending !== null;
  useEffect(() => {
    if (pending === null) return;
    const timer = window.setTimeout(() => setPending(pending > 0 ? pending - 1 : null), 900);
    return () => window.clearTimeout(timer);
  }, [pending]);

  return <section className="panel" aria-label={repo ? t("repository_activity") : t("recent_activity")}>
    <div className="panel-heading">
      <h2 className="section-label"><PixelIcon name="feed" />{t("activity")}</h2>
      <div className="flex items-center gap-3">
        <span role="status" className="text-[11px] text-muted-foreground">
          {history ? `${t("history")} · OpenGit${live ? ` · ${t("stream_status", {status: live.status.replaceAll(" ", "_")})}` : ""}` : repo ? t("sse_demo") : t("poll_30s_demo")}
          {replaying && ` ${visibleEvents.length - pending}/${visibleEvents.length}`}
        </span>
        {repo && !history && visibleEvents.length > 1 && (
          <button type="button" onClick={() => setPending(replaying ? null : visibleEvents.length - 1)}
            className="terminal-link -my-2 flex min-h-9 items-center gap-1"
            aria-label={replaying ? t("stop_replay") : t("replay_sample_events")}>
            {replaying ? <><Square size={12} aria-hidden />{t("stop")}</> : <><Play size={12} aria-hidden />{t("replay")}</>}
          </button>
        )}
      </div>
    </div>
    <ol className="flex flex-col px-4 sm:px-5">
      {/* 保留待播放行的高度，窄屏滚到底部时回放不会改变页面高度。 */}
      {visibleEvents.map((event, index) => (
        <li key={event.id} data-event-id={event.id} className={`border-b border-border last:border-b-0 ${
          index < (pending ?? 0) ? "invisible order-last" : index === pending ? "event-arrival" : ""
        }`}>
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
    {!visibleEvents.length && <p className="p-5 text-sm text-muted-foreground">{t("no_recent_activity")}</p>}
  </section>;
}

export function RepoRow({ repo }: { repo: Repo }) {
  const t = useTranslations("workspace");
  const { isStarred } = useDemo();
  const name = repo.owner + "/" + repo.name;
  const saved = isStarred(repo);
  const color = repo.language === "Rust" ? "var(--amber)" : repo.language === "TypeScript" ? "var(--blue)" : "var(--green)";
  const Privacy = repo.visibility === "PRIVATE" ? LockKeyhole : Users;
  return <Link href={"/repos/" + name} aria-label={t("open_repository", {name})}
    className="group flex items-center justify-between gap-2 border-b border-border px-4 py-4 last:border-b-0 hover:bg-muted sm:px-5">
    <div className="min-w-0">
      <div className="flex items-center gap-2 text-[15px] font-semibold text-primary">
        <span className="break-all"><span className="font-normal text-muted-foreground">{repo.owner}/</span>{repo.name}</span>
        <Privacy size={13} className="text-muted-foreground" aria-label={t(repo.visibility === "PRIVATE" ? "private" : "internal")} />
      </div>
      <p className="mt-1 text-[13px] leading-5">{repo.description}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><i className="size-2" style={{backgroundColor: color}}/>{repo.language === "Unknown" ? t("unknown_language") : repo.language}</span>
        <span className="flex items-center gap-1"><GitBranch size={13} aria-hidden />{repo.branch}</span>
        <span className="flex items-center gap-1"><Star size={13} className={saved ? "text-[var(--amber)]" : ""} fill={saved ? "currentColor" : "none"} aria-hidden />{repo.stars === null ? "—" : repo.stars + Number(saved)}</span>
        <span>{repo.updated ? <DisplayTime value={repo.updated} /> : t("unknown_time")}</span>
      </div>
    </div>
    <ArrowUpRight size={18} className="text-muted-foreground group-hover:text-primary" aria-hidden />
  </Link>;
}
