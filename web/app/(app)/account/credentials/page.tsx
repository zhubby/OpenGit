/**
 * [INPUT]: 当前 OpenGit 账号、完整个人会话和来源站点配置。
 * [OUTPUT]: 个人设置中的第三方代码托管凭证管理。
 * [POS]: 共享应用顶栏的个人设置子页，仅提供来源站点、标签和版本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { KeyRound } from "lucide-react";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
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
    const rows = credentials(user);
    vault = { credentials: rows, instances: instances(rows) };
  } catch { /* 仅返回固定错误，不回退样例。 */ }
  return <SettingsDashboard active="credentials" login={session.login} display={session.display} session={session}>
    <section className="panel" aria-labelledby="token-heading">
      <header className="panel-heading">
        <h2 id="token-heading" className="section-label"><KeyRound aria-hidden />{t("token")}</h2>
      </header>
      <div className="p-4 sm:p-6">
        {vault ? <CredentialManager initial={vault} /> : <p role="alert">{t("credential_forbidden")}</p>}
      </div>
    </section>
  </SettingsDashboard>;
}
