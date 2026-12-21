/**
 * [INPUT]: 当前 OpenGit 账号、完整个人会话和来源站点配置。
 * [OUTPUT]: 本人的第三方代码托管凭证管理界面。
 * [POS]: 个人安全设置子页，仅提供来源站点、标签和版本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { Brand } from "@/components/pixels";
import { CredentialManager } from "@/components/imports/credential-manager";
import { authorize } from "@/lib/imports/access";
import { credentials } from "@/lib/imports/storage";
import { instances } from "@/lib/imports/instances";
export async function generateMetadata() { return { title: (await getTranslations("imports"))("credentials") }; }
export const dynamic = "force-dynamic";
export default async function CredentialsPage() {
  if (process.env.OPENGIT_WEB_DATA_SOURCE !== "remote") notFound();
  const session = await currentSession();
  if (!session) redirect("/login");
  const t = await getTranslations("imports");
  let vault;
  try {
    const { user } = await authorize(session);
    vault = { credentials: credentials(user), instances: instances() };
  } catch { /* 仅返回固定错误，不回退样例。 */ }
  return <main className="crt-grid grid min-h-screen place-items-center px-4 py-10">
    <section className="panel w-full min-w-0 max-w-[620px] space-y-6 p-5 sm:p-9">
      <Brand /><h1 className="font-pixel text-2xl">{t("credentials")}</h1>
      {vault ? <CredentialManager initial={vault} /> : <p role="alert">{t("credential_forbidden")}</p>}
      <nav className="flex flex-wrap gap-5 text-sm">
        <Link href="/account/preferences" className="terminal-link">{(await getTranslations("account"))("preferences")}</Link>
        <Link href="/repos/import" className="terminal-link">{t("title")}</Link>
      </nav>
    </section>
  </main>;
}
