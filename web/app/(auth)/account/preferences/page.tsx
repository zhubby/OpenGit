/**
 * [INPUT]: 当前会话、真实本人语言设置或演示配置。
 * [OUTPUT]: 独立个人设置页面和账户安全入口，加载失败不覆盖偏好。
 * [POS]: 不加载仓库和通知的个人设置路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentSession } from "@/lib/auth/session";
import { readUserPreferences } from "@/lib/account/preferences";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";
import { Brand } from "@/components/pixels";
import { LanguageForm } from "@/components/account/language-form";
export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("preferences") }; }
export default async function PreferencesPage() {
  const t = await getTranslations("account");
  const remote = process.env.OPENGIT_WEB_DATA_SOURCE === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  let initial: LanguagePreference = "auto";
  let failed = false;
  if (session) { try { initial = await readUserPreferences(session.token); } catch { failed = true; } }
  else { const value = (await cookies()).get("opengit_demo_language")?.value; if (isLanguagePreference(value)) initial = value; }
  return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
    <section className="panel w-full min-w-0 max-w-[540px] space-y-6 p-6 sm:p-9">
      <Brand /><h1 className="font-pixel text-3xl">{t("preferences")}</h1>
      {session && <p className="text-sm text-muted-foreground">{t("signedIn", { login: session.login })}</p>}
      {failed ? <div><p role="alert" className="mb-4 text-sm text-destructive">{t("readFailure")}</p><a className="terminal-link" href="/account/preferences">{t("retry")}</a></div> : <LanguageForm initial={initial} demo={!remote} />}
      <nav className="flex flex-wrap gap-5 text-sm">{session && <Link href="/account/security" className="terminal-link">{t("security")}</Link>}<Link href="/" className="terminal-link">{t("back")}</Link></nav>
    </section>
  </main>;
}
