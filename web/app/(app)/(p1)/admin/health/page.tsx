/**
 * [INPUT]: 脱敏健康、统计和监控样例。
 * [OUTPUT]: 管理员健康状态、指标摘要和采样信息。
 * [POS]: P1 admin 健康页面，正式 BFF 通过管理员会话门禁。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { AdminHealthView } from "@/components/directory/admin-health";
import { healthSnapshot } from "@/lib/directory";

export const metadata = { title: "Admin health" };

export default function AdminHealthPage() {
  return <AdminHealthView snapshot={healthSnapshot} />;
}
