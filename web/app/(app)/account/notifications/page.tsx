/**
 * [INPUT]: 当前会话、本人通知偏好和系统发信可用状态。
 * [OUTPUT]: 邮件通知设置、未配置指引或加载失败时重新读取设置的 GET 按钮。
 * [POS]: 个人设置通知页，服务端隔离账号令牌与系统邮箱参数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { EmailNotifications } from "@/components/account/email-notifications";
import { readAccount } from "@/lib/admin/server";
import { currentSession } from "@/lib/auth/session";
import { projectEmailPreferences } from "@/lib/mail";
import { openGitClient } from "@/lib/opengit/grpc";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("common"))("notifications") }; }

export default async function AccountNotificationsPage() {
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  const account = session ? await readAccount(session) : { admin: true, login: "alice", display: "Alice" };
  const t = await getTranslations("notifications.email");
  const initial = session
    ? await openGitClient().getEmailPreferences(session.token).then(projectEmailPreferences).catch(() => null)
    : { email: "", enabled: false, verified: false, available: false };

  return <SettingsDashboard active="notifications" login={account.login} display={account.display} admin={account.admin} session={session ?? undefined}>
    {initial ? <EmailNotifications initial={initial} admin={account.admin} /> :
      <div className="panel space-y-3 p-5 text-sm">
        <p role="alert" className="text-destructive">{t("readFailure")}</p>
        <form method="get" action="/account/notifications">
          <button className="terminal-link" type="submit">{t("retry")}</button>
        </form>
      </div>}
  </SettingsDashboard>;
}
