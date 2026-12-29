/**
 * [INPUT]: 当前仓库的只读 Merge Request fixture 列表。
 * [OUTPUT]: 当前语言的主题状态下拉、计数和带详情短链接的 MR 行。
 * [POS]: P1-A MR 列表原型，不提交写操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { repositoryPath } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { GitMerge, MessageSquare, Plus } from "lucide-react";
import { useState } from "react";
import type { MergeRequest } from "@/lib/reviews";
import { Button } from "@/components/ui/button";
import { MergeFilter, type MergeFilterState } from "./merge-filter";

export function MergeRequestList({ items }: { items: MergeRequest[] }) {
  const t = useTranslations("reviews");
  const [filter, setFilter] = useState<MergeFilterState>("open");
  const matching = (state: MergeFilterState) => state ? items.filter(item => item.state === state.toUpperCase()) : items;
  const visible = matching(filter);

  return (
    <section className="panel" aria-label={t("merge_requests")}>
      <div className="panel-heading">
        <MergeFilter value={filter} onChange={setFilter} count={state => matching(state).length} />
        <Button className="hidden sm:flex" size="sm" variant="outline" disabled title={t("unavailable_in_the_read_only_demo")}>
          <Plus aria-hidden /> {t("new_mr")}
        </Button>
      </div>
      <p role="status" className={visible.length ? "sr-only" : "p-6 text-sm text-muted-foreground"}>
        {visible.length ? t("merge_count", {count: visible.length}) : t("no_matching_merge_requests")}
      </p>
      {visible.map((item) => (
        <Link key={item.number} href={`${repositoryPath(item.repo)}/pulls/${item.number}`}
          className="group flex items-start gap-3 border-b border-border px-4 py-5 last:border-b-0 hover:bg-muted sm:px-5">
          <GitMerge size={18} aria-label={t(item.state)} className={item.state === "OPEN" ? "mt-0.5 text-primary" : "mt-0.5 text-muted-foreground"} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold leading-5 group-hover:text-primary">
              <span className="mr-2 font-normal text-muted-foreground">!{item.number}</span>{item.title}
            </span>
            <span className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{item.author} · {item.source} → {item.target} · <DisplayTime value={item.updated} /></span>
              <span className="border border-border px-1.5 py-0.5 text-[var(--green-dim)]">{t(item.state)}</span>
            </span>
          </span>
          <span className="flex items-center gap-1 pt-1 text-xs text-muted-foreground">
            <MessageSquare size={14} aria-hidden />{item.comments}<span className="sr-only"> {t("comments")}</span>
          </span>
        </Link>
      ))}
    </section>
  );
}
