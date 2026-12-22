/**
 * [INPUT]: 当前会话、真实本人语言设置或演示配置。
 * [OUTPUT]: 个人设置概览、语言选择、改密和当前会话操作，加载失败不覆盖偏好。
 * [POS]: 不加载仓库和通知的个人设置路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { ArrowRight, ChevronDown, Globe2, LockKeyhole, Monitor, ShieldCheck } from "lucide-react";
import { currentSession } from "@/lib/auth/session";
import { readUserPreferences } from "@/lib/account/preferences";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { LanguageForm } from "@/components/account/language-form";
import { DisplayTime } from "@/components/localized-data";
import { LogoutButton } from "@/components/logout-button";
import { PasswordForm } from "@/components/password-form";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("preferences") }; }
export default async function PreferencesPage() {
  const t = await getTranslations("account");
  const auth = await getTranslations("auth");
  const locale = await getLocale();
  const remote = process.env.OPENGIT_WEB_DATA_SOURCE === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  let initial: LanguagePreference = "auto";
  let failed = false;
  if (session) {
    try { initial = await readUserPreferences(session.token); } catch { failed = true; }
  } else {
    const value = (await cookies()).get("opengit_demo_language")?.value;
    if (isLanguagePreference(value)) initial = value;
  }

  return <SettingsDashboard active="preferences" login={session?.login} display={session?.display} session={session ?? undefined} admin={remote ? undefined : true}>
    <section id="language" aria-labelledby="language-heading" className="panel scroll-mt-5">
      <header className="panel-heading">
        <h2 id="language-heading" className="section-label"><Globe2 aria-hidden />{t("interface")}</h2>
        <span className="flex items-center gap-2 text-xs text-primary">
          <span className="size-1.5 bg-current" aria-hidden />
          {t("resolved", { language: locale === "zh-CN" ? "简体中文" : "English" })}
        </span>
      </header>
      {failed ? <div className="p-5">
        <p role="alert" className="mb-4 text-sm text-destructive">{t("readFailure")}</p>
        <a className="terminal-link" href="/account/preferences">{t("retry")}</a>
      </div> : <LanguageForm initial={initial} demo={!remote} />}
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
