/**
 * [INPUT]: 首页可见资源计数和近期活动数量。
 * [OUTPUT]: 按所在栏宽度排列的个人统计卡片、指针光效与像素贡献网格。
 * [POS]: 首页统计卡片，展示层不写入业务数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { Activity, CircleDot, GitMerge } from "lucide-react";
import { PixelIcon } from "@/components/pixel-icons";
import { SpotlightCard } from "./react-bits/spotlight-card";
import type { HomeStats as HomeStatsData } from "@/lib/home-stats";

export function HomeStats({ stats }: { stats: HomeStatsData }) {
  const t = useTranslations("home");
  const total = BigInt(stats.totalContributions);
  const levels = stats.commitTrend.map(({ commits }) => {
    const count = BigInt(commits);
    return count > BigInt("3") ? 3 : count > BigInt("1") ? 2 : count > BigInt("0") ? 1 : 0;
  });
  const statCards = [
    { label: t("repositories_stat"), value: stats.repositories, icon: Activity },
    { label: t("issues_stat"), value: stats.openIssues, icon: CircleDot },
    { label: t("merge_requests_stat"), value: stats.openMergeRequests, icon: GitMerge },
  ];
  return <section className="panel @container" aria-label={t("activity_statistics")}>
    <div className="panel-heading"><h2 className="section-label"><PixelIcon name="feed" />{t("activity_statistics")}</h2><span className="text-xs text-muted-foreground">{t("last_90_days")}</span></div>
    <div className="grid gap-3 p-4 sm:p-5 @min-[450px]:grid-cols-3 @max-[450px]:*:flex @max-[450px]:*:items-center @max-[450px]:*:justify-between">
      {statCards.map(({ icon: Icon, label, value }) => (
        <SpotlightCard key={label}>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon size={14} className="text-primary" aria-hidden />{label}
          </div>
          <p className="font-pixel text-2xl text-primary @min-[450px]:mt-2">{value}</p>
        </SpotlightCard>
      ))}
    </div>
    <div className="border-t border-border px-4 py-4 sm:px-5">
      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground"><span>{t("contributions")}</span><span>{t("contribution_total", { count: total.toString() })}</span></div>
      <div className="grid grid-flow-col grid-rows-5 gap-1" role="img" aria-label={t("contribution_grid", { count: total.toString() })}>
        {levels.map((level, index) => <span key={index} aria-hidden className={`aspect-square min-w-0 border border-border ${level === 0 ? "bg-muted/40" : level === 1 ? "bg-primary/30" : level === 2 ? "bg-primary/60" : "bg-primary"}`} />)}
      </div>
    </div>
    <div className="border-t border-border px-4 py-4 sm:px-5">
      <div className="mb-2 text-xs text-muted-foreground">{t("languages")}</div>
      <div className="flex flex-wrap gap-2">
        {stats.languages.slice(0, 6).map(language => <span key={language.language} className="border border-border px-2 py-1 text-xs">
          {language.language} <span className="text-muted-foreground">{language.files}</span>
        </span>)}
        {!stats.languages.length && <span className="text-xs text-muted-foreground">{t("unknown_language")}</span>}
      </div>
      {stats.sampled || stats.truncated ? <p className="mt-2 text-xs text-[var(--amber)]">{t("stats_limited")}</p> : null}
    </div>
  </section>;
}
