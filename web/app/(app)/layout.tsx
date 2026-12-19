/**
 * [INPUT]: 工作区、仓库或通知页面及服务端生成的发布搜索索引。
 * [OUTPUT]: 在客户端导航间保留演示偏好及通知状态的外壳。
 * [POS]: 登录指引之外的共享布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { releaseLinks } from "@/lib/releases";
import { TerminalFrame } from "@/components/terminal";
import { DemoProvider } from "@/components/demo-state";
import { readNotifications, webDataMode } from "@/lib/opengit/data-source";
import { currentSession } from "@/lib/auth/session";
import { redirect } from "next/navigation";

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const remote = webDataMode() === "remote";
  const session = remote ? await currentSession() : null;
  if (remote && !session) redirect("/login");
  const notifications = await readNotifications();
  return <DemoProvider initialNotifications={notifications}><TerminalFrame releases={releaseLinks} account={remote && session ? { login: session.login, display: session.display, demo: false } : { login: "alice", display: "Demo account", demo: true }}>{children}</TerminalFrame></DemoProvider>;
}
