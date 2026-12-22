/**
 * [INPUT]: 当前加密会话与服务端数据源配置。
 * [OUTPUT]: 个人设置侧栏中的改密界面和凭证管理入口，未登录时跳转登录。
 * [POS]: 账户安全独立页面，不加载仓库与通知。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { LockKeyhole } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { PasswordForm } from "@/components/password-form";
export async function generateMetadata() { return { title: (await getTranslations("account"))("security") }; }
export const dynamic = "force-dynamic";
export default async function SecurityPage() {
  const t = await getTranslations("account");
  const session = await currentSession();
  if (!session) redirect("/login");
  const auth = await getTranslations("auth");
  return <SettingsDashboard active="security" login={session.login} display={session.display} session={session}>
    <section className="panel" aria-labelledby="password-heading">
      <header className="panel-heading">
        <h2 id="password-heading" className="section-label"><LockKeyhole aria-hidden />{auth("changePassword")}</h2>
      </header>
      <div className="max-w-xl space-y-5 p-4 sm:p-6">
        {session.login === "opengit" && <p className="text-sm leading-6 text-[var(--amber)]">{t("securityHelp")}</p>}
        <PasswordForm mode="password" />
      </div>
    </section>
  </SettingsDashboard>;
}
