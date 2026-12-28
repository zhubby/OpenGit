/**
 * [INPUT]: 当前账号可见的仓库、星标状态和展示范围。
 * [OUTPUT]: 仓库目录与星标仓库共用的筛选、排序和计数，星标空态可进入仓库目录。
 * [POS]: 仓库索引交互，清空筛选不会改变星标范围。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ListFilter, Star } from "lucide-react";
import type { Repo } from "@/lib/fixtures";
import { RepoRow } from "@/components/app-shell";
import { useDemo } from "@/components/demo-state";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";

export function RepositoryIndex({ repos, starsOnly = false, initialFilter = "" }: { repos: Repo[]; starsOnly?: boolean; initialFilter?: string }) {
  const t = useTranslations("repository");
  const { isStarred, remote } = useDemo();
  const [filter, setFilter] = useState(initialFilter);
  const [sort, setSort] = useState("recent");
  const scope = starsOnly ? repos.filter(isStarred) : repos;
  const term = filter.trim().toLowerCase();
  const visible = scope.filter(repo =>
    [repo.owner + "/" + repo.name, repo.language, repo.description].join(" ").toLowerCase().includes(term));
  const starCount = (repo: Repo) => (repo.stars ?? 0) + (remote ? Number(isStarred(repo)) - Number(repo.starred) : Number(isStarred(repo)));
  if (sort === "name") visible.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "stars") visible.sort((a, b) => starCount(b) - starCount(a));
  if (sort === "recent") visible.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));

  if (starsOnly && !scope.length) return (
    <section className="panel flex flex-col items-center gap-4 px-4 py-12 text-center" aria-label={t("repository_results")}>
      <Star className="text-[var(--amber)]" size={28} aria-hidden />
      <p role="status" className="text-sm">{t("stars_empty")}</p>
      <Button asChild variant="outline"><Link href="/explore">{t("repositories")}</Link></Button>
    </section>
  );

  const hasCounts = repos.every(repo => repo.stars !== null);
  const options = [
    { value: "recent", label: t(hasCounts ? "recently_updated" : "repository_order") },
    { value: "name", label: t("name_a_z") },
    ...(hasCounts ? [{ value: "stars", label: t("most_stars") }] : []),
  ];
  return <>
    <div className="mb-5 grid gap-3 sm:grid-cols-[minmax(0,1fr)_13rem]">
      <label className="panel flex min-h-11 min-w-0 items-center gap-3 px-3 focus-within:border-primary">
        <ListFilter size={17} className="text-primary" aria-hidden />
        <input type="search" aria-label={t("filter_repositories")} value={filter} onChange={event => setFilter(event.target.value)}
          placeholder={t("owner_name_or_language")} className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none" />
      </label>
      <Select compact label={t("sort_repositories")} options={options} value={sort} onChange={setSort} />
    </div>
    <section className="panel" aria-label={t("repository_results")}>
      <p role="status" className="panel-heading text-xs text-muted-foreground">{t("repository_count", { count: visible.length, total: scope.length })}</p>
      {visible.map(repo => <RepoRow key={repo.owner + "/" + repo.name} repo={repo} />)}
      {!visible.length && <div className="flex flex-wrap items-center gap-3 p-5 text-sm">
        {t("no_matching_repositories")}
        <Button variant="outline" onClick={() => setFilter("")}>{t("reset_filters")}</Button>
      </div>}
    </section>
  </>;
}
