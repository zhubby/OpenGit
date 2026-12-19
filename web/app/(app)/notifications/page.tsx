/**
 * [INPUT]: 当前数据源与已认证工作区的通知状态。
 * [OUTPUT]: 可分页筛选、持久化单条已读、按可见性轮询的收件箱。
 * [POS]: 通知路由，不建立 SSE 连接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NotificationList } from "@/components/notification-list";
import { SectionTitle, StatusLine } from "@/components/terminal";
import { webDataMode } from "@/lib/opengit/data-source";

export const metadata = { title: "Notifications" };

export default function NotificationsPage() {
  const remote = webDataMode() === "remote";
  return <>
    <SectionTitle kicker="WORKSPACE / INBOX" title="Notifications" />
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_300px]">
      <NotificationList />
      <aside className="panel p-5">
        <StatusLine tone="amber">POLL 30s · {remote ? "OpenGit" : "DEMO"}</StatusLine>
        <p className="mt-3 text-[13px] leading-6 text-muted-foreground">
          Open a notification to read its source, or use the checkmark to clear it here.
          {remote ? "Read status is saved by OpenGit. Visible pages refresh every 30 seconds and when you return." : "This demo resets on reload."}
        </p>
      </aside>
    </div>
  </>;
}
