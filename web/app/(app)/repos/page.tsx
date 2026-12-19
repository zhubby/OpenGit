/**
 * [INPUT]: 当前可见仓库、关键字、排序和本地收藏。
 * [OUTPUT]: 支持即时筛选、排序和空状态的仓库列表。
 * [POS]: 仓库索引页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SectionTitle } from "@/components/terminal";
import { RepositoryIndex } from "@/components/repository-index";
import { readRepositories } from "@/lib/opengit/data-source";

export default async function RepositoriesPage() {
  return <><SectionTitle kicker="ALICE / WORKSPACE" title="Repositories" /><RepositoryIndex repos={await readRepositories()} /></>;
}
