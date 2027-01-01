/**
 * [INPUT]: 当前登录会话、界面语言和本人令牌摘要。
 * [OUTPUT]: 本地化访问令牌列表、操作弹窗入口和读取失败重试。
 * [POS]: 个人设置安全区，演示模式只允许预览表单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { TokenManager } from "@/components/account/token-manager";
import { tokenSummaries } from "@/lib/account/tokens";
import { currentSession } from "@/lib/auth/session";
import { webDataMode } from "@/lib/opengit/data-source";
import { openGitClient } from "@/lib/opengit/grpc";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: (await getTranslations("account"))("tokensTitle") }; }

async function readTokens(token: string) {
  const result = await openGitClient().listTokens(token);
  return tokenSummaries(result.tokens);
}

export default async function AccountTokensPage() {
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  const t = await getTranslations("account");
  const tokens = session ? await readTokens(session.token).catch(() => null) : [];
  return <SettingsDashboard active="tokens" login={session?.login} display={session?.display} session={session ?? undefined}>
    {tokens ? <TokenManager initialTokens={tokens} demo={!session} /> :
      <div className="panel space-y-3 p-5 text-sm">
        <p role="alert" className="text-destructive">{t("tokens.readFailure")}</p>
        <form method="get" action="/account/tokens">
          <button className="terminal-link" type="submit">{t("retry")}</button>
        </form>
      </div>}
  </SettingsDashboard>;
}
