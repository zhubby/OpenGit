/**
 * [INPUT]: 本人语言偏好、演示浏览器设置与请求协商后的界面语言。
 * [OUTPUT]: 独立的界面设置页，展示当前语言并在选择时保存。
 * [POS]: 个人设置下的界面分区，读取失败时仅允许重新加载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Globe2, LayoutDashboard } from "lucide-react";
import { currentSession } from "@/lib/auth/session";
import { readUserPreferences } from "@/lib/account/preferences";
import { webDataMode } from "@/lib/opengit/data-source";
import { isLanguagePreference, type LanguagePreference } from "@/i18n/config";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { LanguageForm } from "@/components/account/language-form";
import { HomeLayoutEditor } from "@/components/account/home-layout-editor";
import { DEFAULT_HOME_LAYOUT, projectHomeLayout } from "@/lib/account/home-layout";
import { openGitClient } from "@/lib/opengit/grpc";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("interface") }; }

export default async function InterfacePage() {
  const t = await getTranslations("account");
  const locale = await getLocale();
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  let initial: LanguagePreference | null = "auto";
  if (session) {
    initial = await readUserPreferences(session.token).catch(() => null);
  } else {
    const value = (await cookies()).get("opengit_demo_language")?.value;
    if (isLanguagePreference(value)) initial = value;
  }
  const layout = session ? await (async () => {
    try { return projectHomeLayout(await openGitClient().getHomeLayout(session.token)); }
    catch { return { blocks: [...DEFAULT_HOME_LAYOUT], version: "0" }; }
  })() : { blocks: [...DEFAULT_HOME_LAYOUT], version: "0" };
  return <SettingsDashboard active="interface" login={session?.login} display={session?.display} session={session ?? undefined} admin={remote ? undefined : true}>
    <section id="language" className="panel scroll-mt-5">
      <header className="panel-heading">
        <h2 className="section-label"><Globe2 aria-hidden />{t("language")}</h2>
        <span className="flex items-center gap-2 text-xs text-primary">
          <span className="size-1.5 bg-current" aria-hidden />
          {t("resolved", { language: locale === "zh-CN" ? "简体中文" : "English" })}
        </span>
      </header>
      {initial === null ? <div className="p-5">
        <p role="alert" className="mb-4 text-sm text-destructive">{t("readFailure")}</p>
        <a className="terminal-link" href="/account/interface">{t("retry")}</a>
      </div> : <LanguageForm initial={initial} demo={!remote} />}
    </section>
    <section id="home-layout" className="panel scroll-mt-5">
      <header className="panel-heading"><h2 className="section-label"><LayoutDashboard aria-hidden />{t("homeLayoutTitle")}</h2></header>
      <p className="px-4 pt-4 text-sm leading-6 sm:px-5">{t("homeLayoutHelp")}</p>
      <HomeLayoutEditor initial={layout} demo={!remote} />
    </section>
  </SettingsDashboard>;
}
