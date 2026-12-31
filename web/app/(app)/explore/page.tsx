/**
 * [INPUT]: 配置的数据源与当前账号可见的仓库。
 * [OUTPUT]: 支持读取失败后安全刷新，带个人星标状态的全部可见仓库列表和模糊筛选结果。
 * [POS]: /explore 仓库目录页，由顶部搜索框进入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readProblem } from "@/lib/opengit/read-failure";
import { getTranslations } from "next-intl/server";
import { SectionTitle } from "@/components/terminal";
import { RepositoryIndex } from "@/components/repository-index";
import { readRepositoriesWithStars } from "@/lib/opengit/data-source";

export async function generateMetadata() { return { title: (await getTranslations("repository"))("repositories") }; }

export default async function RepositoriesPage({ searchParams }: { searchParams: Promise<{ query?: string | string[] }> }) {
  try {
    const t = await getTranslations("repository");
    const params = await searchParams;
    const initialFilter = typeof params.query === "string" ? params.query : "";
    return <>
      <SectionTitle title={t("repositories")} />
      <RepositoryIndex key={initialFilter} repos={await readRepositoriesWithStars()} initialFilter={initialFilter} />
    </>;
  } catch (error) { return readProblem(error); }
}
