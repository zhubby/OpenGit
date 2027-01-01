/**
 * [INPUT]: 当前仓库、讨论分类、首批主题及当前会话权限。
 * [OUTPUT]: 双语讨论列表、按状态与分类检索、加载提示、游标续页及按需发帖。
 * [POS]: 仓库讨论区，搜索交给服务端匹配主题和回复。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { MessagesSquare } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { RelativeTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import { RequestFailure } from "@/components/ui/request-failure";
import { Select } from "@/components/ui/select";
import { readResource } from "@/lib/api/recovery";
import { browserWrite } from "@/lib/api/browser-write";
import { forumBatch, forumLimit, type Access, type Topic } from "@/lib/knowledge";
import { repositoryPath } from "@/lib/resource-routes";
import { Category, TopicEditor, TopicState } from "./forum-parts";
import { DirectoryHeader, DirectorySearch, EmptyList, More, useDirectory, useOperation } from "./shared";

export function ForumPage({ repo, initial, categories, access, sampleReplies }: {
  repo: string; initial: Topic[]; categories: string[]; access: Access; sampleReplies?: Record<string, string[]>;
}) {
  const t = useTranslations("knowledge");
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const write = useOperation();
  const api = "/api/repos/" + repo + "/forum";
  const base = repositoryPath(repo) + "/forum/";
  const list = useDirectory(forumBatch(initial), { q: "", state: "all", category: "" }, async (filters, after) => {
    if (access.demo) return forumBatch(initial.filter(topic =>
      (!filters.category || filters.category === topic.category)
      && (filters.state === "all" || topic.closed === (filters.state === "closed"))
      && [topic.title, topic.body, ...sampleReplies?.[topic.id] ?? []]
        .some(value => value.toLowerCase().includes(filters.q.toLowerCase()))));
    const params = new URLSearchParams({ ...filters, after, limit: String(forumLimit + 1) });
    const result = await readResource<{ topics: Topic[] }>(api + "?" + params);
    return forumBatch(result.topics);
  });
  const filtered = !!(list.filters.q || list.filters.category || list.filters.state !== "all");

  return <div className="space-y-5">
    <DirectoryHeader kind="forum" access={access} creating={creating}
      onCreate={access.demo || access.archived ? undefined : () => setCreating(true)} />
    {creating ? <TopicEditor operation={write} categories={categories} selected={list.filters.category}
      onCancel={() => { setCreating(false); write.clear(); }}
      onSubmit={draft => write.run(async () => {
        const { topic } = await browserWrite<{ topic: Topic }>(api, "POST", { ...draft, type: "topic" });
        router.push(base + topic.id);
        router.refresh();
      })} /> : <>
      <DirectorySearch label={t("searchTopics")} query={list.query} onChange={list.setQuery}
        onSearch={() => list.apply()} disabled={list.disabled}>
        <div className="min-w-0 sm:w-52">
          <Select compact label={t("category")} disabled={list.disabled} value={list.filters.category}
            onChange={category => list.apply({ category })} options={[
              { value: "", label: t("allCategories") },
              ...categories.map(value => ({ value, label: value === "general" ? t("general") : value })),
            ]} />
        </div>
      </DirectorySearch>
      {list.failure && <RequestFailure failure={list.failure} />}
      <section className="panel" aria-label={t("topics")} aria-busy={list.pending}>
        <div className="panel-heading">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("filterState")}>
            {["all", "open", "closed"].map(state => <Button key={state} size="sm" variant="ghost"
              aria-pressed={list.filters.state === state} disabled={list.disabled} onClick={() => list.apply({ state })}
              className="px-2 aria-pressed:bg-primary/10 aria-pressed:text-primary sm:px-3">{t(state)}</Button>)}
          </div>
          <span role="status" className="text-xs text-muted-foreground">
            {t(list.next === "0" ? "topicCount" : "moreTopics", { count: list.rows.length })}
          </span>
        </div>
        <div className="divide-y divide-border">
          {list.rows.map(topic => <Link prefetch={false} key={topic.id} href={base + topic.id} className="group flex items-start gap-3 p-4 transition-colors hover:bg-muted sm:gap-4 sm:px-5 sm:py-5">
            <span className="pt-1"><Avatar name={topic.author} /></span>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="min-w-0 font-semibold group-hover:text-primary">{topic.title}</h2>
                <TopicState topic={topic} />
              </div>
              <p className="line-clamp-2 text-sm leading-6 text-muted-foreground">{topic.body}</p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                <Category name={topic.category} /><span className="font-mono">#{topic.id}</span>
                <span>{topic.author}</span><span>·</span><RelativeTime value={topic.updated} />
              </div>
            </div>
          </Link>)}
        </div>
        {!list.rows.length && <EmptyList icon={MessagesSquare} heading={t("noTopics")} description={t("topicsHint")}
          pending={list.pending} filtered={filtered} reset={list.reset} />}
        {list.next !== "0" && <More disabled={list.disabled} onClick={list.more} />}
      </section>
    </>}
  </div>;
}
