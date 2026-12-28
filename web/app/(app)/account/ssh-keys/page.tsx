/**
 * [INPUT]: 远端模式的当前登录会话和本人 SSH 公钥使用记录。
 * [OUTPUT]: 个人 SSH 密钥列表、操作表单或加载失败时重新读取列表的 GET 按钮。
 * [POS]: 共享应用顶栏的个人设置页面，仅向客户端传递密钥摘要。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { SshKeyManager } from "@/components/account/ssh-key-manager";
import { readSshKeys } from "@/lib/account/ssh-keys";
import { currentSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("ssh.title") }; }

export default async function SshKeysPage() {
  const session = process.env.OPENGIT_WEB_DATA_SOURCE === "remote" ? await currentSession() : null;
  if (!session) redirect("/login");
  const t = await getTranslations("account");
  const keys = await readSshKeys(session.token).catch(() => null);
  return <SettingsDashboard active="ssh" login={session.login} display={session.display} session={session}>
    {keys ? <SshKeyManager keys={keys} now={Math.floor(Date.now() / 1000)} /> :
      <div className="panel space-y-3 p-5 text-sm">
        <p role="alert" className="text-destructive">{t("ssh.readFailure")}</p>
        <form method="get" action="/account/ssh-keys">
          <button className="terminal-link" type="submit">{t("retry")}</button>
        </form>
      </div>}
  </SettingsDashboard>;
}
