/**
 * [INPUT]: 配置的数据源与当前账号可见的仓库。
 * [OUTPUT]: 带个人星标状态的全部可见仓库列表。
 * [POS]: 探索页，仅提供筛选和排序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { SectionTitle } from "@/components/terminal";
import { RepositoryIndex } from "@/components/repository-index";
import { readRepositoriesWithStars } from "@/lib/opengit/data-source";

export async function generateMetadata() { return { title: (await getTranslations("repository"))("repositories") }; }

export default async function RepositoriesPage() {
  const t = await getTranslations("repository");
  const common = await getTranslations("common");
  return <>
    <SectionTitle kicker={common("explore")} title={t("repositories")} />
    <RepositoryIndex repos={await readRepositoriesWithStars()} />
  </>;
}
