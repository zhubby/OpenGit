/**
 * [INPUT]: 密码找回令牌查询参数或手工输入、新密码。
 * [OUTPUT]: 密码重置入口与本地化页面标题。
 * [POS]: 1.15 公开账号安全页面。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Brand } from "@/components/pixels";
import { ResetPasswordForm } from "@/components/account-actions";
export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: (await getTranslations("auth"))("resetTitle") };
}

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) { const t = await getTranslations("auth"); const token = (await searchParams).token; return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10"><section className="panel w-full min-w-0 max-w-[460px] space-y-6 p-6 sm:p-9"><Brand /><h1 className="font-pixel text-3xl font-semibold">{t("resetTitle")}</h1><ResetPasswordForm initialToken={typeof token === "string" ? token : ""} /><p className="text-center text-xs text-muted-foreground"><Link href="/login" className="terminal-link">{t("backLogin")}</Link></p></section></main>; }
