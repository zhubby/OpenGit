/**
 * [INPUT]: 管理员会话、仓库路径、所有者、状态与分页游标。
 * [OUTPUT]: 逐次鉴权的实例仓库列表或只读演示列表，翻页保留筛选项。
 * [POS]: Admin 仓库管理独立页面，仅向客户端传递管理摘要。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { AdminRepositoriesView } from "@/components/admin/repositories";
import { directoryQuery, fixturePage, type DirectoryParams } from "@/lib/admin/directory";
import type { RepositoryQuery } from "@/lib/admin/repositories";
import { readAdminRepositoriesPage } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("repositoriesTitle") }; }

function demoRepositories({ query, owner, state, after, limit }: RepositoryQuery) {
  const base = { branch: "main", canRead: false, version: "1", description: "", archived: false, deleted: "0" };
  const rows = [
    { ...base, id: "1", owner: "alice", name: "demo", public: true, canRead: true },
    { ...base, id: "2", owner: "infra", name: "tools", public: false },
    { ...base, id: "3", owner: "infra", name: "legacy", public: false, archived: true },
    { ...base, id: "4", owner: "studio", name: "sandbox", public: false, deleted: "1798761600" },
  ].filter(repo => BigInt(repo.id) > BigInt(after) && (!owner || repo.owner === owner.toLowerCase())
    && (repo.owner + "/" + repo.name).includes(query.toLowerCase())
    && (state === "deleted" ? repo.deleted !== "0" : repo.deleted === "0" && (!state || repo.archived === (state === "archived"))));
  const { items, nextAfter } = fixturePage(rows, limit, repo => repo.id);
  return { repositories: items, nextAfter };
}

export default async function RepositoriesPage({ searchParams }: { searchParams: Promise<DirectoryParams> }) {
  const { input, state, pagination } = directoryQuery("repositories", await searchParams);
  const filters = { query: input.query, owner: input.owner, limit: input.limit, after: input.after ?? "0", state };
  const demo = webDataMode() !== "remote";
  const page = demo ? demoRepositories(filters) : await readAdminRepositoriesPage(filters);
  return <AdminRepositoriesView filters={filters} demo={demo} repositories={page.repositories} pagination={pagination(page.nextAfter)} />;
}
