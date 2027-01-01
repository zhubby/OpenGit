/**
 * [INPUT]: 实时管理员身份、当前配置分区和该分区的实例设置。
 * [OUTPUT]: 可保存的运行参数、注册策略和系统邮箱，以及仅由部署管理的配置说明。
 * [POS]: Admin 系统配置页，按分区加载并逐次核验权限，演示模式只读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ShieldCheck, Server } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { AdminNavigation } from "@/components/admin/navigation";
import { MailSettingsForm } from "@/components/admin/mail-settings-form";
import { RegistrationSettingsForm } from "@/components/admin/registration-settings-form";
import { SystemSettingsForm } from "@/components/admin/system-settings-form";
import { readAdminMailPage, readAdminSettingsPage, requireAdminSettingsPage } from "@/lib/admin/server";
import { defaultSystemSettings } from "@/lib/admin/settings";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("settingsTitle") }; }

const sections = ["runtime", "registration", "mail", "deployment"] as const;
export default async function AdminSettingsPage({ searchParams }: {
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const t = await getTranslations("admin");
  const remote = webDataMode() === "remote";
  const { section } = await searchParams;
  const selected = sections.find(key => key === section) ?? "runtime";
  if (remote && (selected === "registration" || selected === "deployment")) await requireAdminSettingsPage();
  return <>
    <AdminNavigation active="settings" />
    <div className="mb-5">
      <p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />{t("admin_control_plane")}</p>
      <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("settingsTitle")}</h1>
    </div>
    <nav aria-label={t("settingsSections.label")} className="mb-5 flex flex-wrap gap-x-5 border-b border-border">
      {sections.map(key => <a key={key} href={key === "runtime" ? "/admin/settings" : "/admin/settings?section=" + key}
        aria-current={selected === key ? "page" : undefined}
        className="inline-flex min-h-11 items-center border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:text-primary">
        {t(`settingsSections.${key}`)}
      </a>)}
    </nav>
    {selected === "runtime" && <>
      <p className="mb-5 max-w-3xl text-sm leading-6 text-muted-foreground">{t("settings.description")}</p>
      <SystemSettingsForm initial={remote ? await readAdminSettingsPage() : defaultSystemSettings()} demo={!remote} />
    </>}
    {selected === "registration" && <RegistrationSettingsForm demo={!remote} />}
    {selected === "mail" && <>
      <p className="mb-5 max-w-3xl text-sm leading-6 text-muted-foreground">{t("mail.description")}</p>
      <MailSettingsForm initial={remote ? await readAdminMailPage() : {
        enabled: false, host: "", port: 465, security: "tls", username: "", sender: "", hasPassword: false,
      }} demo={!remote} />
    </>}
    {selected === "deployment" && <section className="panel min-w-0 text-sm">
      <header className="panel-heading"><h2 className="section-label"><Server aria-hidden />{t("settingsSections.deployment")}</h2></header>
      <p className="p-4 leading-6 text-muted-foreground sm:p-5">{t("settingsSections.intro")}</p>
      <ul className="divide-y divide-border border-t border-border">
        {(["storage", "network", "identity", "integrations", "recovery"] as const).map(key =>
          <li className="px-4 py-3 leading-6 sm:px-5" key={key}>{t(`settingsSections.${key}`)}</li>)}
      </ul>
    </section>}
  </>;
}
