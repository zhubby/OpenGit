/**
 * [INPUT]: 实时管理员身份与脱敏的系统发信配置。
 * [OUTPUT]: SMTP 配置表单或明确只读的演示预览。
 * [POS]: Admin 管理页，真实模式每次独立复核实例管理员权限。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ShieldCheck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { AdminNavigation } from "@/components/admin/navigation";
import { MailSettingsForm } from "@/components/admin/mail-settings-form";
import { readAdminMailPage } from "@/lib/admin/server";
import { webDataMode } from "@/lib/opengit/data-source";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("admin"))("mailTitle") }; }

export default async function AdminMailPage() {
  const t = await getTranslations("admin");
  const remote = webDataMode() === "remote";
  const initial = remote ? await readAdminMailPage() : {
    enabled: false, host: "", port: 465, security: "tls" as const, username: "", sender: "", hasPassword: false,
  };
  return <>
    <AdminNavigation active="mail" handbook={remote} />
    <div className="mb-5">
      <p className="mb-2 flex items-center gap-2 text-xs tracking-widest text-primary"><ShieldCheck size={15} aria-hidden />{t("admin_control_plane")}</p>
      <h1 className="font-pixel text-4xl font-semibold sm:text-5xl">{t("mailTitle")}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{t("mail.description")}</p>
    </div>
    <MailSettingsForm initial={initial} demo={!remote} />
  </>;
}
