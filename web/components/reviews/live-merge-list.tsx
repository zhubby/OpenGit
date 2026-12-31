/**
 * [INPUT]: 当前仓库真实 MR 首屏、可用来源和浏览器筛选操作。
 * [OUTPUT]: 主题下拉筛选、保留原列表的分页重试及独立新建页短链接。
 * [POS]: 真实 MR 列表闭环，创建表单仅在进入新建页后加载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { RequestFailure } from "@/components/ui/request-failure";
import { asFailure, type WriteFailure } from "@/lib/api/browser-write";
import { Button } from "@/components/ui/button";
import { DisplayTime } from "@/components/localized-data";
import { repositoryPath } from "@/lib/resource-routes";
import type { LiveMergeItem } from "@/lib/reviews-live/projection";
import { failureKey, mergeFetch } from "@/lib/reviews-live/browser";
import { MergeFilter, type MergeFilterState } from "./merge-filter";

type Props = { repo: string; initial: LiveMergeItem[]; canCreate: boolean };

export function LiveMergeList({ repo, initial, canCreate }: Props) {
  const t = useTranslations("reviews");
  const path = repositoryPath(repo) + "/pulls";
  const [items, setItems] = useState(initial);
  const [state, setState] = useState<MergeFilterState>("");
  const [more, setMore] = useState(initial.length === 50);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ failure: WriteFailure; filter: MergeFilterState; append: boolean }>();
  const lock = useRef(false);

  async function load(nextState: MergeFilterState, append: boolean) {
    if (lock.current || (error?.failure.retryAt ?? 0) > Date.now()) return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      const after = append ? items.at(-1)?.number ?? "0" : "0";
      const query = new URLSearchParams({ limit: "50", after, state: nextState });
      const page = await mergeFetch<{ items: LiveMergeItem[] }>(`/api/repos/${repo}/pulls?${query}`);
      setItems(previous => append
        ? [...previous, ...page.items.filter(item => !previous.some(old => old.number === item.number))]
        : page.items);
      setMore(page.items.length === 50);
      setState(nextState);
    } catch (cause) {
      const failure = asFailure(cause);
      if (failure.kind === "forbidden") { setItems([]); setMore(false); }
      setError({ failure, filter: nextState, append });
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return <section className="panel" aria-label={t("merge_requests")}>
    <div className="panel-heading">
      <MergeFilter disabled={pending} value={state} onChange={value => void load(value, false)} />
      {canCreate && <Button asChild><Link href={path + "/new"} prefetch={false}><Plus aria-hidden />{t("new_mr")}</Link></Button>}
    </div>
    {error && <RequestFailure failure={error.failure} message={t(failureKey(error.failure))}
      onRetry={() => void load(error.filter, error.append && !error.failure.resyncRequired)} />}
    {!error && !pending && !items.length && <p className="p-5 text-sm text-muted-foreground">{t("no_matching_merge_requests")}</p>}
    {items.map(item => <Link key={item.number} href={`${path}/${item.number}`} className="block border-b border-border p-5 text-sm hover:bg-muted">
      <strong className="break-words">!{item.number} {item.title}</strong>
      <span className="mt-2 block break-all text-xs text-muted-foreground">
        {item.author} · {item.head} → {item.base} · {t(["open", "merged", "closed"].includes(item.state) ? item.state.toUpperCase() : "OPEN")} {item.draft && t("draft")} · <DisplayTime value={item.updated} />
      </span>
    </Link>)}
    {more && !error && <div className="p-4"><Button disabled={pending} onClick={() => void load(state, true)}>{t("load_more")}</Button></div>}
  </section>;
}
