/**
 * [INPUT]: 当前会话、实时个人资料、本人通知邮箱与演示账号。
 * [OUTPUT]: 个人信息、随机头像、改密与会话管理，邮箱读取失败不影响其他操作。
 * [POS]: 共用应用顶栏的个人设置默认页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowRight, ChevronDown, LockKeyhole, Monitor, ShieldCheck, UserRound } from "lucide-react";
import { currentSession } from "@/lib/auth/session";
import { readAccount } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";
import { projectEmailPreferences } from "@/lib/mail";
import { openGitClient } from "@/lib/opengit/grpc";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { RandomAvatar } from "@/components/account/random-avatar";
import { DisplayTime } from "@/components/localized-data";
import { LogoutButton } from "@/components/logout-button";
import { PasswordForm } from "@/components/password-form";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("profile") }; }

export default async function ProfilePage() {
  const t = await getTranslations("account");
  const auth = await getTranslations("auth");
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");

  const [account, notifications] = session ? await Promise.all([
    readAccount(session),
    openGitClient().getEmailPreferences(session.token).then(projectEmailPreferences).catch(() => null),
  ]) : [{ login: "alice", display: "Alice", admin: true }, { email: "", verified: false }];
  const email = notifications?.email ?? "";
  const details = [
    { label: t("username"), value: "@" + account.login },
    { label: t("displayName"), value: account.display },
    { label: t("role"), value: t(account.admin ? "administrator" : "user") },
    { label: t("email"), value: <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {email && <span className="min-w-0">{email}</span>}
      <Link href="/account/notifications" className="terminal-link inline-flex items-center gap-1">
        {!notifications ? t("emailUnavailable") : !email ? t("setEmail") : t(notifications.verified ? "verified" : "unverified")}
        <ArrowRight size={14} aria-hidden />
      </Link>
    </div> },
  ];
  return <SettingsDashboard active="profile" login={account.login} display={account.display} session={session ?? undefined} admin={account.admin}>
    <section id="profile" aria-labelledby="profile-heading" className="panel">
      <header className="panel-heading">
        <h2 id="profile-heading" className="section-label"><UserRound aria-hidden />{t("details")}</h2>
      </header>
      <div className="p-4 sm:p-5">
        <RandomAvatar login={account.login} />
        <dl className="mt-5 divide-y divide-border border-t border-border text-sm leading-5">
          {details.map(({ label, value }) => <div key={label} className="grid items-center gap-1 pt-3 not-last:pb-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
          </div>)}
        </dl>
      </div>
    </section>
    <section id="account-security" className="panel scroll-mt-5" aria-labelledby="security-heading">
      <header className="panel-heading">
        <h2 id="security-heading" className="section-label"><ShieldCheck aria-hidden />{t("security")}</h2>
      </header>
      {session ? <>
        {session.login === "opengit" && <p className="px-4 pt-4 text-sm leading-6 text-[var(--amber)] sm:px-5">{t("securityHelp")}</p>}
        <details className="group border-b border-border">
          <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 text-sm transition-colors hover:bg-muted sm:px-5 [&::-webkit-details-marker]:hidden">
            <LockKeyhole size={17} className="text-muted-foreground" aria-hidden />
            {auth("changePassword")}
            <ChevronDown size={17} className="ml-auto text-primary transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="max-w-xl px-4 pb-6 sm:px-5"><PasswordForm mode="password" /></div>
        </details>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <Monitor size={17} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
            <div>
              <h3 className="text-sm">{t("session")}</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("sessionLimit")} <DisplayTime value={new Date(session.expiresAt).toISOString()} /></p>
            </div>
          </div>
          <div className="text-sm"><LogoutButton /></div>
        </div>
      </> : <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 p-4 sm:p-5">
        <p className="max-w-md text-sm leading-6 text-muted-foreground">{t("securitySignIn")}</p>
        <Link href="/login" className="group inline-flex min-h-11 items-center gap-2 text-sm text-primary">
          {auth("signIn")}<ArrowRight size={16} className="transition-transform group-hover:translate-x-1" aria-hidden />
        </Link>
      </div>}
    </section>
  </SettingsDashboard>;
}
