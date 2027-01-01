/**
 * [INPUT]: Admin 会话、运维 RPC 快照或本地演示数据。
 * [OUTPUT]: 带双语标题的索引、备份、维护、服务令牌和任务管理入口。
 * [POS]: 真实页面逐次复核实例管理员身份，演示模式保留只读样例。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { AdminOperationsView } from "@/components/admin/operations";
import type { OperationsSnapshot } from "@/lib/admin/operations";
import { readAdminOperationsPage } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("operations") }; }

const demoSnapshot: OperationsSnapshot = {
  index: { indexes: [{ state: "ready" }, { state: "ready" }, { state: "building" }], truncated: false },
  monitoring: {
    running: false,
    lastVerify: { completed: "3", skipped: "0", failed: "0", finished: "1798761600" },
    lastGc: { completed: "2", skipped: "1", failed: "0", finished: "1798758000" },
  },
  tasks: { tasks: [
    { id: "00000000000040008000000000000001", kind: "search.index", state: "running", attempts: "1", updated: "1798761700" },
    { id: "00000000000040008000000000000002", kind: "repository.import", state: "failed", attempts: "5", updated: "1798761200" },
    { id: "00000000000040008000000000000003", kind: "maintenance.gc", state: "succeeded", attempts: "1", updated: "1798758000" },
  ] },
};

export default async function AdminOperationsPage() {
  const demo = webDataMode() !== "remote";
  return <AdminOperationsView initial={demo ? demoSnapshot : await readAdminOperationsPage()} demo={demo} />;
}
