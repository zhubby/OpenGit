/**
 * [INPUT]: 地址栏中的代码搜索短语与可见仓库列表。
 * [OUTPUT]: 跨仓代码搜索页面及可分页的源码命中。
 * [POS]: 顶部 CommandBar 的代码搜索落点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { UnifiedSearch } from "@/components/unified-search";
import { SectionTitle } from "@/components/terminal";
import { readRepositories } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: (await getTranslations("search"))("page_title") };
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; kind?: string | string[]; repo?: string | string[]; revision?: string | string[]; path?: string | string[] }> }) {
  const t = await getTranslations("search");
  const params = await searchParams;
  const initialQuery = typeof params.q === "string" ? params.q : "";
  const kinds = Array.isArray(params.kind) ? params.kind : typeof params.kind === "string" ? [params.kind] : [];
  const initialRepo = typeof params.repo === "string" ? params.repo : "";
  const initialRevision = typeof params.revision === "string" ? params.revision : "";
  const initialPath = typeof params.path === "string" ? params.path : "";
  return <><SectionTitle kicker={t("kicker")} title={t("page_title")} detail={t("page_description")} /><UnifiedSearch repos={await readRepositories()} initialQuery={initialQuery} initialKinds={kinds} initialRepo={initialRepo} initialRevision={initialRevision} initialPath={initialPath} /></>;
}
