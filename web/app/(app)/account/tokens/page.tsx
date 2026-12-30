/**
 * [INPUT]: 当前登录会话和令牌摘要。
 * [OUTPUT]: 个人访问令牌设置页。
 * [POS]: 账户设置安全区。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth/session";
import { openGitClient } from "@/lib/opengit/grpc";
import { SettingsDashboard } from "@/components/account/settings-dashboard";
import { TokenManager } from "@/components/account/token-manager";
import { webDataMode } from "@/lib/opengit/data-source";
export const dynamic = "force-dynamic";
export async function generateMetadata() { return { title: "Access tokens" }; }
export default async function AccountTokensPage() {
  const session = await currentSession(); if (webDataMode() === "remote" && !session) redirect("/login");
  const tokens = session && webDataMode() === "remote" ? await openGitClient().listTokens(session.token).then(result => Array.isArray(result.tokens) ? result.tokens.map(value => { const row = value as Record<string, unknown>; return { id: String(row.id ?? ""), name: String(row.name ?? ""), repo: String(row.repo ?? ""), role: String(row.role ?? "0"), expires: String(row.expires ?? "0"), service: row.service === true, lastUsed: String(row.lastUsed ?? row.last_used ?? "0"), scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [] }; }) : []).catch(() => []) : [];
  return <SettingsDashboard active="tokens" login={session?.login ?? "alice"} display={session?.display ?? "Demo account"} session={session ?? undefined}><TokenManager initialTokens={tokens} /></SettingsDashboard>;
}
