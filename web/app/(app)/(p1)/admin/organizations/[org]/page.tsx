/**
 * [INPUT]: Admin 会话和组织名。
 * [OUTPUT]: 实例级组织详情与聚合统计。
 * [POS]: 只读 P0 管理页，每次页面请求复核管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { AdminOrganizationView } from "@/components/admin/directory";
import { readAdminOrganizationPage } from "@/lib/admin/server";
export const dynamic = "force-dynamic";
export default async function AdminOrganizationPage({ params }: { params: Promise<{ org: string }> }) { return <AdminOrganizationView organization={await readAdminOrganizationPage((await params).org)} />; }
