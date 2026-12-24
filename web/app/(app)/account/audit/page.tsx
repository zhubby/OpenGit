/**
 * [INPUT]: 当前管理员会话、审计游标和真实 OpenGit 审计事件。
 * [OUTPUT]: 个人设置中的管理员审计日志分页。
 * [POS]: 应用共享顶栏下的个人设置，服务端每次请求重新校验实例管理员权限。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { LiveAdminAudit } from "@/components/admin/audit";
import { AuditTable } from "@/components/directory/admin-panels";
import { auditEvents } from "@/lib/directory";
import { currentSession } from "@/lib/auth/session";
import { readAdminAuditPage } from "@/lib/admin/server";
import { strictNonNegativeInt } from "@/lib/api/opengit";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("common"))("audit") }; }

export default async function AccountAuditPage({ searchParams }: { searchParams: Promise<{ after?: string | string[] }> }) {
  if (webDataMode() !== "remote") {
    return <SettingsDashboard active="audit" login="alice" display="Demo account" admin>
      <AuditTable events={auditEvents} />
    </SettingsDashboard>;
  }
  const session = await currentSession();
  if (!session) redirect("/login");
  const { after } = await searchParams;
  const cursor = typeof after === "undefined" ? "0" : typeof after === "string" ? strictNonNegativeInt(after) : null;
  if (cursor === null) notFound();
  const audit = await readAdminAuditPage(cursor);
  return <SettingsDashboard active="audit" login={session.login} display={session.display} session={session}>
    <LiveAdminAudit audit={audit} after={cursor} basePath="/account/audit" navigation={false} heading={false} />
  </SettingsDashboard>;
}
