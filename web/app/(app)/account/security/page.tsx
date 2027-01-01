/**
 * [INPUT]: 当前加密会话与服务端数据源配置。
 * [OUTPUT]: 改密弹窗入口、邮箱验证、双重身份验证、当前会话到期时间与退出入口，未登录时跳转登录。
 * [POS]: 应用共享顶栏下的账户安全独立页面。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { LockKeyhole, Monitor } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { ChangePasswordButton } from "@/components/account/change-password-dialog";
import { DisplayTime } from "@/components/localized-data";
import { LogoutButton } from "@/components/logout-button";
import { TwoFactorSettings } from "@/components/two-factor-settings";
import { EmailVerificationSettings } from "@/components/email-verification-settings";

export async function generateMetadata() { return { title: (await getTranslations("account"))("security") }; }
export const dynamic = "force-dynamic";
export default async function SecurityPage() {
  const t = await getTranslations("account");
  const session = await currentSession();
  if (!session) redirect("/login");
  const auth = await getTranslations("auth");
  return <SettingsDashboard active="security" login={session.login} display={session.display} session={session}>
    <section className="panel flex flex-wrap items-center justify-between gap-4 p-4 sm:p-6" aria-labelledby="password-heading">
      <div className="flex min-w-0 flex-[1_1_18rem] items-start gap-3">
        <LockKeyhole size={17} className="mt-0.5 shrink-0 text-primary" aria-hidden />
        <div>
          <h2 id="password-heading" className="text-sm font-semibold">{auth("password")}</h2>
          {session.login === "opengit"
            ? <p className="mt-1 text-xs leading-5 text-[var(--amber)]">{t("securityHelp")}</p>
            : <p className="mt-1 text-xs leading-5 text-muted-foreground">{auth("changeHint")}</p>}
        </div>
      </div>
      <ChangePasswordButton />
    </section>
    <EmailVerificationSettings />
    <TwoFactorSettings />
    <section className="panel w-full min-w-0 flex flex-wrap items-center justify-between gap-3 overflow-hidden p-4 sm:p-6" aria-labelledby="session-heading">
      <div className="flex items-start gap-3">
        <Monitor size={17} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
        <div>
          <h2 id="session-heading" className="text-sm">{t("session")}</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("sessionLimit")} <DisplayTime value={new Date(session.expiresAt).toISOString()} /></p>
        </div>
      </div>
      <div className="text-sm"><LogoutButton /></div>
    </section>
  </SettingsDashboard>;
}
