/**
 * [INPUT]: 运行时数据源、当前会话、远端账户权限和工作区页面。
 * [OUTPUT]: 每次布局请求复核账户权限后提供管理入口、通知和工作区外壳。
 * [POS]: 登录指引之外的动态共享布局，不缓存会话中的管理员标记作为授权依据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { releaseLinks } from "@/lib/releases";
import { TerminalFrame } from "@/components/terminal";
import { DemoProvider } from "@/components/demo-state";
import { readNotifications, readRepositories, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";
import { readWorkspaceAccount } from "@/lib/admin/server";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  const account = remote && session
    ? await readWorkspaceAccount(session)
    : { login: "alice", display: "Demo account", demo: true, admin: true };
  const notifications = await readNotifications();
  return <DemoProvider key={session?.login ?? "demo"} remote={remote} initialNotifications={notifications}><TerminalFrame releases={remote ? [] : releaseLinks} account={account} searchRepos={remote ? await readRepositories() : undefined}>{children}</TerminalFrame></DemoProvider>;
}
