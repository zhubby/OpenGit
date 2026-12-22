/**
 * [INPUT]: 演示账户、OpenGit 账号密码或个人令牌与首次访问入口。
 * [OUTPUT]: 密码与令牌会话交换表单、注册及 og 指引链接。
 * [POS]: 读取运行时数据源的动态登录页面，远端模式通过 BFF 建立会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/components/interactive";
import { PasswordForm } from "@/components/password-form";
import { Brand } from "@/components/pixels";
import { webDataMode } from "@/lib/opengit/data-source";
import { AuthMethodTabs } from "@/components/auth-method-tabs";
import { LoginCodeShowcase } from "@/components/login-code-showcase";

export async function generateMetadata() { return { title: (await getTranslations("auth"))("loginTitle") }; }
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const t = await getTranslations("auth");
  const remote = webDataMode() === "remote";
  return (
    <main className="crt-grid min-h-screen lg:grid lg:grid-cols-[minmax(0,1.14fr)_minmax(420px,.86fr)]">
      <LoginCodeShowcase labels={{
        kicker: t("showcaseKicker"), title: t("showcaseTitle"), description: t("showcaseDescription"), live: t("showcaseLive"), language: t("showcaseLanguage"), connected: t("showcaseConnected"), branch: t("showcaseBranch"), event: t("showcaseEvent"),
        languageNames: { typescript: t("languageTypescript"), rust: t("languageRust"), go: t("languageGo"), python: t("languagePython"), bash: t("languageBash") },
      }} />
      <section className="flex min-h-screen min-w-0 items-center justify-center px-4 py-8 sm:px-8 sm:py-12 lg:px-10">
        <div className="panel w-full min-w-0 max-w-[500px]">
        <div className="h-28 border-b border-border bg-[url('/ridge.svg')] bg-cover bg-right" />
        <div className="p-6 sm:p-9">
          <Brand />
          <h1 className="mt-5 mb-7 font-pixel text-3xl font-semibold">{t("openTitle")}</h1>
          <AuthMethodTabs
            defaultMethod={remote ? "password" : "token"}
            labels={{ password: t("passwordLogin"), token: t("tokenLogin"), methods: t("loginMethods") }}
            password={<>
                <PasswordForm mode="login" enabled={remote} />
                <p className="mt-5 border border-border p-3 text-xs leading-5 text-muted-foreground">{t("initialAdmin")}</p>
              </>}
            token={<LoginForm remote={remote} />}
          />
          <p className="mt-6 text-center text-xs text-muted-foreground">
            {t("firstTime")} <Link href="/register" className="terminal-link whitespace-nowrap">{t("createLink")}</Link>
          </p>
          <p className="mt-3 text-center text-xs text-muted-foreground"><Link href="/activate" className="terminal-link">{t("cliLink")}</Link></p>
        </div>
        </div>
      </section>
    </main>
  );
}
