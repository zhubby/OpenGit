/**
 * [INPUT]: 运行时数据源、当前会话、远端账户权限和应用页面。
 * [OUTPUT]: 支持读取失败后安全刷新，每次布局请求复核账户权限和本人头像后提供管理入口、通知和应用外壳。
 * [POS]: 登录指引之外的动态共享布局，不缓存会话中的管理员标记作为授权依据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readProblem } from "@/lib/opengit/read-failure";
import { cookies } from "next/headers";
import { AvatarProvider } from "@/components/account/avatar";
import { releaseLinks } from "@/lib/releases";
import { TerminalFrame } from "@/components/terminal";
import { DemoProvider } from "@/components/demo-state";
import { readNotifications, readRepositories, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";
import { readAccount } from "@/lib/admin/server";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  try {
    const remote = webDataMode() === "remote";
    const session = remote ? await currentSession() : null;
    if (remote && !session) redirect("/login");
    const account = remote && session
      ? await readAccount(session)
      : { login: "alice", display: "Demo account", demo: true, admin: true, avatarSeed: (await cookies()).get("opengit_demo_avatar")?.value ?? "" };
    const notifications = await readNotifications();
    return <AvatarProvider login={account.login} seed={account.avatarSeed} remote={remote}>
      <DemoProvider key={session?.login ?? "demo"} remote={remote} initialNotifications={notifications}><TerminalFrame releases={remote ? [] : releaseLinks} account={account} searchRepos={remote ? await readRepositories() : undefined}>{children}</TerminalFrame></DemoProvider>
    </AvatarProvider>;
  } catch (error) { return readProblem(error); }
}
