/**
 * [INPUT]: Admin 会话和组织目录筛选。
 * [OUTPUT]: 实例级组织目录。
 * [POS]: 每次页面请求复核管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { AdminOrganizationsView } from "@/components/admin/directory";
import { readAdminOrganizationsPage } from "@/lib/admin/server";
import { organizations as fixtureOrganizations } from "@/lib/directory";
import { webDataMode } from "@/lib/opengit/data-source";
export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("organizationsTitle") }; }
export default async function AdminOrganizationsPage({ searchParams }: { searchParams: Promise<{ q?: string; after?: string }> }) { const query = await searchParams; const page = webDataMode() === "remote" ? await readAdminOrganizationsPage({ query: query.q, after: query.after, limit: 30 }) : { organizations: fixtureOrganizations.map(org => ({ name: org.name, description: org.description, avatarSeed: org.avatarSeed ?? "", owner: "alice", members: String(org.memberCount), repositories: String(org.repositoryCount), projects: "0" })), nextAfter: null }; return <AdminOrganizationsView page={page} query={query.q} />; }
