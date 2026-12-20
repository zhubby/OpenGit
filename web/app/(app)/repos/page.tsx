/**
 * [INPUT]: 配置的数据源与当前账号可见的仓库。
 * [OUTPUT]: 当前语言的仓库索引页面。
 * [POS]: P0 仓库列表路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { SectionTitle } from "@/components/terminal";
import { RepositoryIndex } from "@/components/repository-index";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { readRepositories, webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata() { return { title: (await getTranslations("repository"))("repositories") }; }

export default async function RepositoriesPage() {
  const t = await getTranslations("repository");
  return <><SectionTitle kicker={t("workspace_kicker")} title={t("repositories")} />{webDataMode() === "remote" && <div className="mb-4"><Button asChild><Link href="/repos/new">{t("create_repository")}</Link></Button></div>}<RepositoryIndex repos={await readRepositories()} /></>;
}
