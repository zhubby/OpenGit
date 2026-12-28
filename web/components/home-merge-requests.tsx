/**
 * [INPUT]: 当前首页打开的 Merge Request 摘要。
 * [OUTPUT]: 带详情短链接的未关闭 MR 卡片和仓库目录入口。
 * [POS]: 首页协作摘要，不承载写操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { repositoryPath } from "@/lib/resource-routes";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { GitMerge, MessageSquare } from "lucide-react";
import { DisplayTime } from "@/components/localized-data";
import type { MergeRequestSummary } from "@/lib/opengit/data-source";

export function HomeMergeRequests({ items }: { items: MergeRequestSummary[] }) {
  const t = useTranslations("home");
  const visible = items.filter(item => item.state.toLowerCase() === "open" && !item.draft);
  return <section className="panel" aria-label={t("open_merge_requests")}>
    <div className="panel-heading"><h2 className="section-label"><GitMerge size={16} aria-hidden />{t("open_merge_requests")}</h2><Link href="/explore" className="terminal-link text-xs">{t("view_all")}</Link></div>
    {visible.map(item => <Link key={`${item.repo}/${item.number}`} href={`${repositoryPath(item.repo)}/pulls/${item.number}`} className="group flex items-start gap-3 border-b border-border p-4 last:border-0 hover:bg-muted sm:p-5">
      <GitMerge size={18} className="mt-0.5 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1"><span className="block break-words text-sm font-semibold group-hover:text-primary"><span className="mr-2 font-normal text-muted-foreground">!{item.number}</span>{item.title}</span><span className="mt-2 block break-all text-xs text-muted-foreground">{item.repo} · {item.author} · {item.head} → {item.base} · <DisplayTime value={item.updated} /></span></span><MessageSquare size={14} className="mt-1 shrink-0 text-muted-foreground" aria-hidden />
    </Link>)}
    {!visible.length && <p className="p-5 text-sm text-muted-foreground">{t("no_open_merge_requests")}</p>}
  </section>;
}
