/**
 * [INPUT]: 登录演示账户的本地通知。
 * [OUTPUT]: 可筛选、单条标记并跳转的收件箱。
 * [POS]: 通知路由，不建立 SSE 连接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NotificationList } from "@/components/notification-list";
import { SectionTitle, StatusLine } from "@/components/terminal";

export const metadata = { title: "Notifications" };

export default function NotificationsPage() {
  return <>
    <SectionTitle kicker="ALICE / INBOX" title="Notifications" />
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_300px]">
      <NotificationList />
      <aside className="panel p-5">
        <StatusLine tone="amber">POLL 30s · DEMO</StatusLine>
        <p className="mt-3 text-[13px] leading-6 text-muted-foreground">
          Open a notification to read its source, or use the checkmark to clear it here.
          This demo resets on reload.
        </p>
      </aside>
    </div>
  </>;
}
