/**
 * [INPUT]: 当前可见仓库、关键字、排序和本地收藏。
 * [OUTPUT]: 支持即时筛选、排序和空状态的仓库列表。
 * [POS]: 仓库索引页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { ListFilter, Star } from "lucide-react";
import { RepoRow } from "@/components/app-shell";
import { useDemo } from "@/components/demo-state";
import { SectionTitle } from "@/components/terminal";
import { Button } from "@/components/ui/button";
import { repos } from "@/lib/fixtures";

export default function RepositoriesPage() {
  const { starred } = useDemo();
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("recent");
  const [savedOnly, setSavedOnly] = useState(false);
  const visible = repos.filter(repo => {
    const key = repo.owner + "/" + repo.name;
    return (!savedOnly || starred.includes(key)) &&
      [key, repo.language, repo.description].join(" ").toLowerCase().includes(filter.trim().toLowerCase());
  });
  if (sort === "name") visible.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "stars") visible.sort((a, b) => b.stars - a.stars);

  return <>
    <SectionTitle kicker="ALICE / WORKSPACE" title="Repositories" />
    <div className="mb-5 flex flex-wrap gap-3">
      <label className="panel flex h-10 min-w-0 flex-[1_0_100%] items-center gap-3 px-3 focus-within:border-primary sm:flex-1">
        <ListFilter size={17} className="text-primary" aria-hidden />
        <input type="search" aria-label="Filter repositories" value={filter} onChange={e => setFilter(e.target.value)}
          placeholder="Owner, name or language" className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none"/>
      </label>
      <Button variant={savedOnly ? "default" : "outline"} aria-pressed={savedOnly} onClick={() => setSavedOnly(!savedOnly)}>
        <Star aria-hidden /> Starred
      </Button>
      <select aria-label="Sort repositories" className="panel px-3 text-xs" value={sort} onChange={e => setSort(e.target.value)}>
        <option value="recent">Recently updated</option>
        <option value="name">Name A–Z</option>
        <option value="stars">Most stars</option>
      </select>
    </div>
    <section className="panel" aria-label="Repository results">
      <p role="status" className="panel-heading text-xs text-muted-foreground">{visible.length} of {repos.length} repositories</p>
      {visible.map(repo => <RepoRow key={repo.owner + "/" + repo.name} repo={repo} />)}
      {!visible.length && <div className="flex flex-wrap items-center gap-3 p-5 text-sm">
        No matching repositories.
        <Button variant="outline" onClick={() => { setFilter(""); setSavedOnly(false); }}>Reset filters</Button>
      </div>}
    </section>
  </>;
}
