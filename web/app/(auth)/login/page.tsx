/**
 * [INPUT]: 演示账户或 OpenGit 个人令牌与首次访问入口。
 * [OUTPUT]: 演示工作区入口或真实会话交换表单与 og 指引链接。
 * [POS]: 读取运行时数据源的动态登录页面，远端模式通过 BFF 建立会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { LoginForm } from "@/components/interactive";
import { Brand } from "@/components/pixels";
import { webDataMode } from "@/lib/opengit/data-source";

export const metadata = { title: "OpenGit session" };
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
      <section className="panel w-full min-w-0 max-w-[460px]">
        <div className="h-28 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-right" />
        <div className="p-6 sm:p-9">
          <Brand />
          <h1 className="mt-5 mb-7 font-pixel text-3xl font-semibold">Open a session</h1>
          <LoginForm remote={webDataMode() === "remote"} />
          <p className="mt-6 text-center text-xs text-muted-foreground">
            First time here? <Link href="/activate" className="terminal-link whitespace-nowrap">Activate with og ↗</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
