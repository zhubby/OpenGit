/**
 * [INPUT]: Admin 会话和运维 RPC 快照。
 * [OUTPUT]: 搜索索引、备份、维护与任务入口。
 * [POS]: Admin 控制台。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";
import { AdminOperationsView } from "@/components/admin/operations";
export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("operations") }; }
export default async function AdminOperationsPage() { if (webDataMode() !== "remote") return <AdminOperationsView initial={{ index: { indexes: [] }, monitoring: {}, tasks: { tasks: [] } }} />; const session = await currentSession(); if (!session || !session.admin) redirect("/login"); const client = openGitClient(); const [index, monitoring, tasks] = await Promise.all([client.getSearchIndexStatus(session.token, { repo: "", after: "0", limit: "100" }), client.getMonitoring(session.token), client.listPlatformTasks(session.token, { after: "", limit: "50", kind: "" })]); return <AdminOperationsView initial={{ index, monitoring, tasks }} />; }
