/**
 * [INPUT]: 当前加密会话与服务端数据源配置。
 * [OUTPUT]: 本人改密界面，未登录时跳转登录。
 * [POS]: 账户安全独立页面，不加载仓库与通知。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { Brand } from "@/components/pixels";
import { PasswordForm } from "@/components/password-form";
export async function generateMetadata() { return { title: (await getTranslations("account"))("security") }; }
export const dynamic = "force-dynamic";
export default async function SecurityPage() {
  const t = await getTranslations("account");
  const session = await currentSession();
  if (!session) redirect("/login");
  return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
    <section className="panel w-full min-w-0 max-w-[460px] space-y-6 p-6 sm:p-9">
      <Brand /><h1 className="font-pixel text-3xl font-semibold">{t("security")}</h1>
      <p className="text-sm text-muted-foreground">{t("securityHelp", { login: session.login })}</p>
      <Link href="/account/preferences" className="terminal-link">{t("preferences")}</Link>
      <PasswordForm mode="password" />
      <Link href="/" className="terminal-link text-sm">{t("back")}</Link>
    </section>
  </main>;
}
