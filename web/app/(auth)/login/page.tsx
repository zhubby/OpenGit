/**
 * [INPUT]: 演示账户、OpenGit 用户名或邮箱与密码或个人令牌及改密完成标记。
 * [OUTPUT]: 有效会话返回首页，密码与令牌表单共享保持登录选择，改密后显示重新登录提示。
 * [POS]: 读取运行时数据源的动态登录页面，远端模式通过 BFF 建立会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { liveProfile } from "@/lib/admin/access";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/components/interactive";
import { PasswordForm } from "@/components/password-form";
import { RememberLoginProvider } from "@/components/remember-login";
import { LoginBrand } from "@/components/pixels";
import { webDataMode } from "@/lib/opengit/data-source";
import { AuthMethodTabs } from "@/components/auth-method-tabs";
import { LoginCodeShowcase } from "@/components/login-code-showcase";
import { TwoFactorLoginForm } from "@/components/two-factor-login-form";

export async function generateMetadata() { return { title: (await getTranslations("auth"))("loginTitle") }; }
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ passwordChanged?: string | string[]; challenge?: string | string[] }> }) {
  const t = await getTranslations("auth");
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (session && await liveProfile(session).catch(() => null)) redirect("/");
  const params = await searchParams;
  const passwordChanged = remote && params.passwordChanged === "1";
  const challenge = remote && params.challenge === "1";
  return (
    <main className="login-page-shell crt-grid flex h-[100svh] min-h-0 flex-col overflow-hidden lg:grid lg:grid-cols-[minmax(0,1.14fr)_minmax(420px,.86fr)]">
      <LoginCodeShowcase labels={{
        kicker: t("showcaseKicker"), title: t("showcaseTitle"), description: t("showcaseDescription"), language: t("showcaseLanguage"), branch: t("showcaseBranch"), event: t("showcaseEvent"),
        languageNames: { typescript: t("languageTypescript"), rust: t("languageRust"), go: t("languageGo"), python: t("languagePython"), bash: t("languageBash") },
      }} />
      <section className="login-auth-pane flex min-h-0 min-w-0 flex-1 justify-center overflow-y-auto px-4 py-4 sm:px-8 sm:py-7 lg:px-10 lg:py-10">
        <div className="login-auth-content my-auto w-full min-w-0 max-w-[500px]">
        <LoginBrand />
        <div className="px-1 sm:px-3">
          <h1 className="mt-4 mb-5 font-pixel text-2xl font-semibold sm:mt-5 sm:mb-7 sm:text-3xl">{t("openTitle")}</h1>
          {passwordChanged && <p role="status" className="mb-4 text-sm text-primary">{t("passwordSuccess")}</p>}
          <RememberLoginProvider>
            <AuthMethodTabs
              defaultMethod={remote ? "password" : "token"}
              labels={{ password: t("passwordLogin"), token: t("tokenLogin"), methods: t("loginMethods") }}
              password={<>
                {challenge ? <TwoFactorLoginForm /> : <PasswordForm mode="login" enabled={remote} />}
                <p className="mt-5 border border-border p-3 text-xs leading-5 text-muted-foreground">{t("initialAdmin")}</p>
              </>}
              token={<LoginForm remote={remote} />}
            />
          </RememberLoginProvider>
          <p className="mt-6 text-center text-xs text-muted-foreground">
            {t("firstTime")} <Link href="/register" className="terminal-link whitespace-nowrap">{t("createLink")}</Link>
          </p>
          {remote && <p className="mt-3 text-center text-xs text-muted-foreground"><Link href="/forgot-password" className="terminal-link">{t("forgotLink")}</Link></p>}
          <p className="mt-3 text-center text-xs text-muted-foreground"><Link href="/activate" className="terminal-link">{t("cliLink")}</Link></p>
        </div>
        </div>
      </section>
    </main>
  );
}
