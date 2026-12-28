/**
 * [INPUT]: 短路径中的仓库所有者、名称与当前会话可见的默认分支统计。
 * [OUTPUT]: 双语统计页标题和统计面板，路径规则限制时提示不可用。
 * [POS]: 与概览、代码同级的仓库统计路由，复用仓库布局和只读统计接口。
 * [PROTOCOL]: 修改后核对文件头、web/AGENTS.md 和项目地图。
 */
import { repositoryParams } from "../route-params";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { RepositoryCodeStats } from "@/components/repository-code-stats";
import { readRepositoryCodeStats, WebDataSourceError } from "@/lib/opengit/data-source";

type Props = { params: Promise<{ owner: string; repo: string }> };

export async function generateMetadata({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  const t = await getTranslations("repository");
  return { title: t("code_statistics_title", { name: `${owner}/${repo}` }) };
}

export default async function RepositoryStatsPage({ params }: Props) {
  const { owner, repo } = await repositoryParams(params);
  try {
    const stats = await readRepositoryCodeStats(owner, repo);
    return <RepositoryCodeStats stats={stats} />;
  } catch (error) {
    if (!(error instanceof WebDataSourceError)) throw error;
    if ([401, 403, 404].includes(error.status)) notFound();
    if (error.status !== 412) throw error;
    const t = await getTranslations("repository");
    return <section className="panel p-5">
      <h1 className="text-lg font-semibold">{t("code_statistics")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("code_statistics_restricted")}</p>
    </section>;
  }
}
