/**
 * [INPUT]: 服务器提供的仓库投影与本地演示状态。
 * [OUTPUT]: 当前语言的仓库筛选、排序、收藏和远端仓库导入入口。
 * [POS]: P0 仓库列表的客户端交互。
 * [PROTOCOL]: Update this header, then check AGENTS.md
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

export function RepositoryIndex({ repos }: { repos: Repo[] }) {
  const t = useTranslations("repository");
  const { starred, remote } = useDemo();
  const imp = useTranslations("imports");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("recent");
  const [savedOnly, setSavedOnly] = useState(false);
  const visible = repos.filter((repo) => {
    const key = `${repo.owner}/${repo.name}`;
    return (!savedOnly || starred.includes(key)) && [key, repo.language, repo.description].join(" ").toLowerCase().includes(filter.trim().toLowerCase());
  });
  if (sort === "name") visible.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "stars") visible.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1));

  return <>
    <div className="mb-5 flex flex-wrap gap-3">
      <label className="panel flex h-10 min-w-0 flex-[1_0_100%] items-center gap-3 px-3 focus-within:border-primary sm:flex-1">
        <ListFilter size={17} className="text-primary" aria-hidden />
        <input type="search" aria-label={t("filter_repositories")} value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("owner_name_or_language")} className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none" />
      </label>
      {remote && <Button asChild variant="outline"><Link href="/repos/import">{imp("title")}</Link></Button>}
      <Button variant={savedOnly ? "default" : "outline"} aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}><Star aria-hidden /> {t("starred")}</Button>
      <select aria-label={t("sort_repositories")} className="panel px-3 text-xs" value={sort} onChange={(event) => setSort(event.target.value)}><option value="recent">{t(repos.some(repo => repo.stars === null) ? "repository_order" : "recently_updated")}</option><option value="name">{t("name_a_z")}</option>{repos.every(repo => repo.stars !== null) && <option value="stars">{t("most_stars")}</option>}</select>
    </div>
    <section className="panel" aria-label={t("repository_results")}>
      <p role="status" className="panel-heading text-xs text-muted-foreground">{t("repository_count", {count: visible.length, total: repos.length})}</p>
      {visible.map((repo) => <RepoRow key={`${repo.owner}/${repo.name}`} repo={repo} />)}
      {!visible.length && <div className="flex flex-wrap items-center gap-3 p-5 text-sm">{t("no_matching_repositories")}<Button variant="outline" onClick={() => { setFilter(""); setSavedOnly(false); }}>{t("reset_filters")}</Button></div>}
    </section>
  </>;
}
