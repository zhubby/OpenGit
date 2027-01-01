/**
 * [INPUT]: 实时管理员身份、当前配置分区和该分区的实例设置。
 * [OUTPUT]: 可保存的运行参数、注册策略、系统邮箱和附件对象存储，以及部署策略、重启设置和当前状态。
 * [POS]: Admin 系统配置页，按分区加载并逐次核验权限，演示模式只读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ShieldCheck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { AdminNavigation } from "@/components/admin/navigation";
import { MailSettingsForm } from "@/components/admin/mail-settings-form";
import { RegistrationSettingsForm } from "@/components/admin/registration-settings-form";
import { SystemSettingsForm } from "@/components/admin/system-settings-form";
import { ObjectStorageForm } from "@/components/admin/object-storage-form";
import { localStorageDefaults } from "@/lib/admin/object-storage";
import { DeploymentSettingsForm } from "@/components/admin/deployment-settings-form";
import { deploymentPreview } from "@/lib/admin/deployment";
import { readAdminDeploymentPage, readAdminMailPage, readAdminObjectStoragePage, readAdminSettingsPage, requireAdminSettingsPage } from "@/lib/admin/server";
import { defaultSystemSettings } from "@/lib/admin/settings";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("settingsTitle") }; }

const sections = ["runtime", "registration", "mail", "object-storage", "deployment"] as const;
export default async function AdminSettingsPage({ searchParams }: {
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const t = await getTranslations("admin");
  const remote = webDataMode() === "remote";
  const { section } = await searchParams;
  const selected = sections.find(key => key === section) ?? "runtime";
  if (remote && selected === "registration") await requireAdminSettingsPage();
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
    {selected === "object-storage" && <ObjectStorageForm
      initial={remote ? await readAdminObjectStoragePage() : localStorageDefaults} demo={!remote} />}
    {selected === "deployment" && <DeploymentSettingsForm
      initial={remote ? await readAdminDeploymentPage() : deploymentPreview()} demo={!remote} />}
  </>;
}
