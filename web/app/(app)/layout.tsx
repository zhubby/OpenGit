/**
 * [INPUT]: 运行时数据源、当前会话、工作区页面及发布搜索索引。
 * [OUTPUT]: 每次请求校验远端会话并提供账户、通知和工作区外壳。
 * [POS]: 登录指引之外的动态共享布局，禁止构建时固化演示内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { releaseLinks } from "@/lib/releases";
import { TerminalFrame } from "@/components/terminal";
import { DemoProvider } from "@/components/demo-state";
import { readNotifications, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  const notifications = await readNotifications();
  return <DemoProvider key={session?.login ?? "demo"} remote={remote} initialNotifications={notifications}><TerminalFrame releases={releaseLinks} account={remote && session ? { login: session.login, display: session.display, demo: false } : { login: "alice", display: "Demo account", demo: true }}>{children}</TerminalFrame></DemoProvider>;
}
