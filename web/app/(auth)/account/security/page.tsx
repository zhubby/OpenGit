/**
 * [INPUT]: 当前加密会话与服务端数据源配置。
 * [OUTPUT]: 本人改密界面，未登录时跳转登录。
 * [POS]: 账户安全独立页面，不加载仓库与通知。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { Brand } from "@/components/pixels";
import { PasswordForm } from "@/components/password-form";
export const metadata = { title: "Account security" };
export const dynamic = "force-dynamic";
export default async function SecurityPage() {
  const session = await currentSession();
  if (!session) redirect("/login");
  return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
    <section className="panel w-full min-w-0 max-w-[460px] space-y-6 p-6 sm:p-9">
      <Brand /><h1 className="font-pixel text-3xl font-semibold">Account security</h1>
      <p className="text-sm text-muted-foreground">Signed in as {session.login}. Change the initial administrator password before sharing remote access.</p>
      <PasswordForm mode="password" />
      <Link href="/" className="terminal-link text-sm">Back to workspace →</Link>
    </section>
  </main>;
}
