/**
 * [INPUT]: 地址栏中的搜索模式、关键词、多仓筛选、保存查询名称与续读位置。
 * [OUTPUT]: 可分享和刷新的全局资源、代码与符号搜索页面。
 * [POS]: 顶部 CommandBar 的统一搜索落点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { globalSearchKinds, UnifiedSearch } from "@/components/unified-search";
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
  const repeated = (key: string) => Array.isArray(params[key]) ? params[key] : field(key) ? [field(key)] : [];
  const kinds = repeated("kind").map(kind => kind === "mr" ? "merge_request" : kind);
  const initial = {
    query: field("q"), kinds: kinds.includes("symbol") ? ["symbol"] : kinds.length ? kinds : globalSearchKinds,
    repos: repeated("repo"), saved: field("saved"), revision: field("revision"), path: field("path"),
    name: field("name"), language: field("language"), symbolKind: field("symbolKind"),
  };
  const position = { cursor: field("cursor"), after: field("after") };
  return <>
    <SectionTitle kicker={t("kicker")} title={t("page_title")} detail={t("page_description")} />
    <UnifiedSearch key={JSON.stringify([initial, position])} repos={await readRepositories()} initial={initial} position={position} />
  </>;
}
