/**
 * [INPUT]: 首页可见资源计数、统计时段与默认分支的个人提交记录。
 * [OUTPUT]: 按所在栏宽度排列的个人统计卡片、指针光效、逐日贡献图和采样提示。
 * [POS]: 首页统计卡片，展示层不写入业务数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { Activity, CircleDot, GitMerge } from "lucide-react";
import { PixelIcon } from "@/components/pixel-icons";
import { ContributionGrid } from "./contribution-grid";
import { SpotlightCard } from "./react-bits/spotlight-card";
import type { HomeStats as HomeStatsData } from "@/lib/home-stats";

export function HomeStats({ stats }: { stats: HomeStatsData }) {
  const t = useTranslations("home");
  const statCards = [
    { label: t("repositories_stat"), value: stats.repositories, icon: Activity },
    { label: t("issues_stat"), value: stats.openIssues, icon: CircleDot },
    { label: t("merge_requests_stat"), value: stats.openMergeRequests, icon: GitMerge },
  ];
  return <section className="panel @container" aria-label={t("activity_statistics")}>
    <div className="panel-heading"><h2 className="section-label"><PixelIcon name="feed" />{t("activity_statistics")}</h2><span className="text-xs text-muted-foreground">{t("activity_window", { days: stats.windowDays })}</span></div>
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
      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground"><span>{t("contributions")}</span><span>{t("contribution_total", { count: stats.totalContributions })}</span></div>
      <ContributionGrid buckets={stats.commitTrend} total={stats.totalContributions} />
      {stats.sampled || stats.truncated ? <p className="mt-2 text-xs text-[var(--amber)]">{t("stats_limited")}</p> : null}
    </div>
  </section>;
}
