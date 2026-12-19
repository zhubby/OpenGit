/**
 * [INPUT]: 运行时数据源和新用户的账号密码。
 * [OUTPUT]: 普通用户注册界面，演示模式提示真实服务配置。
 * [POS]: 登录前公开注册入口，权限由后端固定。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import Link from "next/link";
import { Brand } from "@/components/pixels";
import { PasswordForm } from "@/components/password-form";
import { webDataMode } from "@/lib/opengit/data-source";
export const metadata = { title: "Create an OpenGit account" };
export const dynamic = "force-dynamic";
export default function RegisterPage() {
  return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
    <section className="panel w-full min-w-0 max-w-[460px] space-y-6 p-6 sm:p-9">
      <Brand /><h1 className="font-pixel text-3xl font-semibold">Create an account</h1>
      {webDataMode() === "remote" ? <PasswordForm mode="register" /> : <p className="text-sm text-muted-foreground">Registration requires a configured OpenGit service. This preview uses sample data.</p>}
      <p className="text-center text-xs text-muted-foreground">Already registered? <Link href="/login" className="terminal-link">Sign in →</Link></p>
    </section>
  </main>;
}
