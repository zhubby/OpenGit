/**
 * [INPUT]: 仓库短路径、数据源与真实或演示 Release 列表。
 * [OUTPUT]: 双语版本列表、草稿标记、稳定版筛选和远端创建发布弹窗入口。
 * [POS]: P1-B 仓库发布入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

import { repositoryParams } from "../../route-params";
import { getTranslations } from "next-intl/server";
import { Archive } from "lucide-react";
import { ReleaseList } from "@/components/releases/release-list";
import { webDataMode } from "@/lib/opengit/data-source";
import { readLiveReleases } from "@/lib/releases-live/read";
import { releasesForRepo } from "@/lib/releases";
import { ReleaseEditor } from "@/components/releases/release-editor";

export async function generateMetadata() {
  const t = await getTranslations("releases");
  return { title: t("releases") };
}

export default async function ReleasesPage({ params }: { params: Promise<{ owner: string; repo: string }> }) {
  const t = await getTranslations("releases");
  const { owner, repo } = await repositoryParams(params);
  const remote = webDataMode() === "remote";
  const items = remote ? await readLiveReleases(owner, repo) : releasesForRepo(`${owner}/${repo}`);
  return <>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="mb-2 text-xs tracking-widest text-primary">{t("build_archive")}</div>
        <h1 className="font-pixel text-4xl font-semibold">{t("releases")}</h1>
      </div>
      {remote ? <ReleaseEditor repo={`${owner}/${repo}`} /> : <Archive className="size-8 text-primary" aria-hidden />}
    </div>
    <p className="mb-5 max-w-2xl text-sm leading-6 text-muted-foreground">{t("stable_artifacts_and_development_snapshots_with_verifiable_asset_sum")}</p>
    <ReleaseList items={items} remote={remote} />
  </>;
}
