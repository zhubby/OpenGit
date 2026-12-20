/**
 * [INPUT]: 仓库 owner、repo 和静态 Release 列表。
 * [OUTPUT]: 当前语言的只读版本列表与稳定版筛选。
 * [POS]: P1-B 仓库发布入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { Archive } from "lucide-react";
import { ReleaseList } from "@/components/releases/release-list";
import { releasesForRepo } from "@/lib/releases";

export async function generateMetadata() {
  const t = await getTranslations("releases");
  return { title: t("releases") };
}

export default async function ReleasesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("releases");
  const { owner, repo } = await params;
  const items = releasesForRepo(`${owner}/${repo}`);
  return <><div className="mb-5 flex items-center justify-between gap-3"><div><div className="mb-2 text-xs tracking-widest text-primary">{t("build_archive")}</div><h1 className="font-pixel text-4xl font-semibold">{t("releases")}</h1></div><Archive className="size-8 text-primary" aria-hidden /></div><p className="mb-5 max-w-2xl text-sm leading-6 text-muted-foreground">{t("stable_artifacts_and_development_snapshots_with_verifiable_asset_sum")}</p><ReleaseList items={items} /></>;
}
