/**
 * [INPUT]: 地址栏中的代码搜索短语与可见仓库列表。
 * [OUTPUT]: 工作区跨仓代码搜索页面及可分页的源码命中。
 * [POS]: 顶部 CommandBar 的代码搜索落点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { CodeSearch } from "@/components/code-search";
import { SectionTitle } from "@/components/terminal";
import { readRepositories } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: (await getTranslations("search"))("page_title") };
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const t = await getTranslations("search");
  const params = await searchParams;
  const initialQuery = typeof params.q === "string" ? params.q : "";
  return <><SectionTitle kicker={t("kicker")} title={t("page_title")} detail={t("page_description")} /><CodeSearch repos={await readRepositories()} initialQuery={initialQuery} /></>;
}
