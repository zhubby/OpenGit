/**
 * [INPUT]: Admin 会话和项目目录筛选。
 * [OUTPUT]: 实例级项目目录。
 * [POS]: 每次页面请求复核管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { AdminProjectsView } from "@/components/admin/directory";
import { readAdminProjectsPage } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";
export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("projectsTitle") }; }
export default async function AdminProjectsPage({ searchParams }: { searchParams: Promise<{ q?: string; owner?: string; after?: string; closed?: string }> }) { const query = await searchParams; const page = webDataMode() === "remote" ? await readAdminProjectsPage({ query: query.q, owner: query.owner, after: query.after, limit: 30, includeClosed: query.closed === "1" }) : { projects: [{ id: "00000000000040008000000000000001", owner: "studio", name: "roadmap", description: "Small tools with a deliberate surface area.", closed: false, version: "1", updated: "0", cursor: "1" }, { id: "00000000000040008000000000000002", owner: "infra", name: "operations", description: "Operations and policy planning.", closed: true, version: "2", updated: "0", cursor: "2" }], nextAfter: null }; return <AdminProjectsView page={page} query={query.q} owner={query.owner} includeClosed={query.closed === "1"} />; }
