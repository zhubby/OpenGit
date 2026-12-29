/**
 * [INPUT]: 当前仓库真实或演示 Release 列表与草稿可见性。
 * [OUTPUT]: 当前语言的稳定版和预览版筛选、可读标签详情链接、精简说明与资产计数。
 * [POS]: Release 列表交互与真实详情入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

"use client";

import { releaseHref } from "@/lib/resource-routes";
import { useTranslations } from "next-intl";
import { DisplayTime } from "@/components/localized-data";
import Link from "next/link";
import { Archive, Download } from "lucide-react";
import { useState } from "react";
import type { Release } from "@/lib/releases";
import { Button } from "@/components/ui/button";

// 列表整行是链接，仅展示一段简短文本，完整富文本和可交互链接留在详情页。
function summary(body: string) {
  return body.slice(0, 512)
    .replace(/^\s*(?:#{1,6}|[-*+]|>|\d+\.)\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2");
}

export function ReleaseList({ items, remote = false }: { items: (Release & { draft?: boolean })[]; remote?: boolean }) {
  const t = useTranslations("releases");
  const [showPreview, setShowPreview] = useState(true);
  const visible = items.filter((item) => showPreview || !item.prerelease);
  return <section className="panel" aria-label={t("releases")}>
    <div className="panel-heading"><div className="flex items-center gap-1" role="group" aria-label={t("filter_releases")}><Button size="sm" variant={showPreview ? "default" : "ghost"} aria-pressed={showPreview} onClick={() => setShowPreview(true)}>{t("all_count", {count: items.length})}</Button><Button size="sm" variant={!showPreview ? "default" : "ghost"} aria-pressed={!showPreview} onClick={() => setShowPreview(false)}>{t("stable_count", {count: items.filter((item) => !item.prerelease).length})}</Button></div><span className="text-xs text-muted-foreground">{t(remote ? "verified_asset_summaries" : "signed_asset_summaries")}</span></div>
    {visible.map((item) => <Link key={item.tag} href={releaseHref(item.repo, item.tag)} className="group flex items-start gap-3 border-b border-border px-4 py-5 last:border-b-0 hover:bg-muted sm:px-5"><Archive size={18} className="mt-0.5 text-primary" aria-hidden /><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="flex flex-wrap items-center gap-2 text-sm font-semibold group-hover:text-primary"><span>{item.title}</span><code className="border border-border px-1.5 py-0.5 text-xs text-primary">{item.tag}</code>{item.draft && <span className="text-xs text-[var(--amber)]">{t("draft")}</span>}{item.prerelease && <span className="text-xs text-[var(--amber)]">{t("preview")}</span>}</span><span className="mt-2 block text-xs text-muted-foreground">{item.author} · <DisplayTime value={item.created} /> · {t("assets_count", {count: item.assets.length})}</span><span className="mt-2 line-clamp-2 text-[13px] leading-5 text-muted-foreground">{summary(item.body)}</span></span><span className="flex items-center gap-1 text-xs text-muted-foreground"><Download size={14} aria-hidden />{item.assets.length}</span></Link>)}
    {!visible.length && <p role="status" className="p-6 text-sm text-muted-foreground">{t("no_stable_releases_yet")}</p>}
  </section>;
}
