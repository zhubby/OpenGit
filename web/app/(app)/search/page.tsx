/**
 * [INPUT]: 地址栏中的搜索模式、关键词、符号筛选条件与可见仓库列表。
 * [OUTPUT]: 可分享和刷新的代码、资源与符号搜索页面。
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

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const t = await getTranslations("search");
  const params = await searchParams;
  const field = (key: string) => typeof params[key] === "string" ? params[key] : "";
  const kinds = Array.isArray(params.kind) ? params.kind : field("kind") ? [field("kind")] : [];
  const initial = {
    query: field("q"), kinds: kinds.includes("symbol") ? ["symbol"] : kinds,
    repo: field("repo"), revision: field("revision"), path: field("path"),
    name: field("name"), language: field("language"), symbolKind: field("symbolKind"),
  };
  return <>
    <SectionTitle kicker={t("kicker")} title={t("page_title")} detail={t("page_description")} />
    <UnifiedSearch key={JSON.stringify(initial)} repos={await readRepositories()} initial={initial} />
  </>;
}
