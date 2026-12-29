/**
 * [INPUT]: 运行时数据源和新用户的用户名、账号邮箱和密码。
 * [OUTPUT]: 普通用户注册界面，演示模式提示真实服务配置。
 * [POS]: 登录前公开注册入口，权限由后端固定。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Brand } from "@/components/pixels";
import { PasswordForm } from "@/components/password-form";
import { webDataMode } from "@/lib/opengit/data-source";
export async function generateMetadata() { return { title: (await getTranslations("auth"))("createTitle") }; }
export const dynamic = "force-dynamic";
export default async function RegisterPage() {
  const t = await getTranslations("auth");
  return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
    <section className="panel w-full min-w-0 max-w-[460px] space-y-6 p-6 sm:p-9">
      <Brand /><h1 className="font-pixel text-3xl font-semibold">{t("createHeading")}</h1>
      {webDataMode() === "remote" ? <PasswordForm mode="register" /> : <p className="text-sm text-muted-foreground">{t("registrationPreview")}</p>}
      <p className="text-center text-xs text-muted-foreground">{t("registered")} <Link href="/login" className="terminal-link">{t("signInLink")}</Link></p>
    </section>
  </main>;
}
