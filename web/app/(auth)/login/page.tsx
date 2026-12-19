/**
 * [INPUT]: 演示账户、OpenGit 账号密码或个人令牌与首次访问入口。
 * [OUTPUT]: 密码与令牌会话交换表单、注册及 og 指引链接。
 * [POS]: 读取运行时数据源的动态登录页面，远端模式通过 BFF 建立会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { LoginForm } from "@/components/interactive";
import { PasswordForm } from "@/components/password-form";
import { Brand } from "@/components/pixels";
import { webDataMode } from "@/lib/opengit/data-source";

export const metadata = { title: "OpenGit session" };
export const dynamic = "force-dynamic";

export default function LoginPage() {
  const remote = webDataMode() === "remote";
  return (
    <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
      <section className="panel w-full min-w-0 max-w-[460px]">
        <div className="h-28 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-right" />
        <div className="p-6 sm:p-9">
          <Brand />
          <h1 className="mt-5 mb-7 font-pixel text-3xl font-semibold">Open a session</h1>
          {remote && <><PasswordForm mode="login" />
            <p className="my-5 border border-border p-3 text-xs leading-5 text-muted-foreground">The initial administrator is opengit / opengit. Change this password in Account security before remote use. Existing installations keep their current accounts.</p>
            <h2 className="mb-4 text-sm font-semibold">Personal token login</h2></>}
          <LoginForm remote={remote} />
          <p className="mt-6 text-center text-xs text-muted-foreground">
            First time here? <Link href="/register" className="terminal-link whitespace-nowrap">Create account →</Link>
          </p>
          <p className="mt-3 text-center text-xs text-muted-foreground"><Link href="/activate" className="terminal-link">Invitation and CLI access ↗</Link></p>
        </div>
      </section>
    </main>
  );
}
