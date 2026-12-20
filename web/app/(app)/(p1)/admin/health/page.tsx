/**
 * [INPUT]: 数据源模式、当前远端管理员会话和真实健康监控数据。
 * [OUTPUT]: 已授权的真实健康页面或独立 fixture 角色预览。
 * [POS]: Admin 健康页面，每次远端请求在服务端复核管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */

import { getTranslations } from "next-intl/server";
import { AdminHealthView } from "@/components/directory/admin-health";
import { healthSnapshot } from "@/lib/directory";
import { LiveAdminHealth } from "@/components/admin/health";
import { readAdminHealthPage } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";

export async function generateMetadata() { return { title: (await getTranslations("admin"))("health") }; }

export default async function AdminHealthPage() {
  if (webDataMode() === "remote") return <LiveAdminHealth health={await readAdminHealthPage()} />;
  return <AdminHealthView snapshot={healthSnapshot} />;
}
